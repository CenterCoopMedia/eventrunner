#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const IMMUTABLE_ACTION = /^[^@:/\s]+\/[^@\s]+@[0-9a-f]{40}$/i;

function yamlCode(line) {
  let quote = '';
  for (let i = 0; i < line.length; i += 1) {
    const character = line[i];
    if (quote) {
      if (quote === "'" && character === "'" && line[i + 1] === "'") {
        i += 1;
      } else if (quote === '"' && character === '\\') {
        i += 1;
      } else if (character === quote) {
        quote = '';
      }
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function scalar(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed[0] === trimmed.at(-1) && (trimmed[0] === "'" || trimmed[0] === '"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function flowHasWritePermission(value) {
  const unquoted = value.replace(/["']/g, '');
  return /(?:^|[{,]\s*)[a-z][a-z0-9-]*\s*:\s*write(?:\s*[,}]|$)/i.test(unquoted);
}

function hasWritePermission(source) {
  let permissionsIndent = null;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = yamlCode(rawLine);
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)[0].length;
    if (permissionsIndent !== null && indent <= permissionsIndent) permissionsIndent = null;

    const block = line.trim().match(/^(?:["']?permissions["']?)\s*:\s*(.*)$/i);
    if (block) {
      const value = block[1].trim();
      if (scalar(value).toLowerCase() === 'write-all' || flowHasWritePermission(value)) return true;
      if (!value || value.startsWith('&')) {
        permissionsIndent = indent;
      } else if (scalar(value).toLowerCase() !== 'read-all' && value !== '{}') {
        // Aliases and unfamiliar permission forms are privileged unless their
        // effective values can be proven read-only from this workflow source.
        return true;
      }
      continue;
    }

    if (permissionsIndent !== null && indent > permissionsIndent) {
      if (line.trim().startsWith('<<:')) return true;
      const permission = line.trim().match(/^(?:["']?[a-z][a-z0-9-]*["']?)\s*:\s*(.+)$/i);
      if (permission) {
        const value = scalar(permission[1]).toLowerCase();
        if (value === 'write') return true;
        if (value !== 'read' && value !== 'none') return true;
      }
    }
  }
  return false;
}

function usesReferences(line) {
  const references = [];
  const pattern = /(?:^|[-{,]\s*)(?:["']?uses["']?)\s*:\s*(?:"([^"]*)"|'((?:''|[^'])*)'|([^,\s}\]]+))/gi;
  let match;
  while ((match = pattern.exec(line.trim())) !== null) {
    references.push(match[1] ?? match[2]?.replace(/''/g, "'") ?? match[3]);
  }
  return references;
}

function inspectWorkflow(file, source, privileged = hasWritePermission(source)) {
  if (!privileged) return [];
  const violations = [];
  source.split(/\r?\n/).forEach((rawLine, index) => {
    const line = yamlCode(rawLine);
    for (const reference of usesReferences(line)) {
      if (reference.startsWith('./')) continue;
      if (!IMMUTABLE_ACTION.test(reference)) {
        violations.push({ file, line: index + 1, reference });
      }
    }
  });
  return violations;
}

function inspectSources(sources) {
  const byFile = new Map(sources.map(({ file, source }) => [file, source]));
  const privileged = new Set(sources.filter(({ source }) => hasWritePermission(source)).map(({ file }) => file));
  const pending = [...privileged];
  while (pending.length > 0) {
    const file = pending.pop();
    for (const rawLine of byFile.get(file).split(/\r?\n/)) {
      for (const reference of usesReferences(yamlCode(rawLine))) {
        if (!reference.startsWith('./')) continue;
        const target = path.posix.normalize(reference.slice(2));
        if (!target.startsWith('.github/workflows/') || !byFile.has(target) || privileged.has(target)) continue;
        privileged.add(target);
        pending.push(target);
      }
    }
  }
  return [...privileged].sort().flatMap((file) => inspectWorkflow(file, byFile.get(file), true));
}

function inspectDirectory(root) {
  const directory = path.join(root, '.github', 'workflows');
  const sources = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((entry) => {
      const file = path.posix.join('.github', 'workflows', entry.name);
      return { file, source: fs.readFileSync(path.join(directory, entry.name), 'utf8') };
    });
  return inspectSources(sources);
}

function main(argv = process.argv.slice(2)) {
  if (argv.length > 1) {
    console.error('Usage: node scripts/ci/check-action-pins.cjs [repository-root]');
    return 2;
  }
  const violations = inspectDirectory(path.resolve(argv[0] || process.cwd()));
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line}: external Action must use a full commit SHA (found ${violation.reference})`);
  }
  if (violations.length > 0) return 1;
  console.log('Every external Action in a write-capable workflow uses a full commit SHA.');
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { hasWritePermission, inspectDirectory, inspectSources, inspectWorkflow, main };
