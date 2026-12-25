'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RULESET_PATTERN, MODEL_WORDS, hasReviewCredit, stripAttribution, cleanText, run } = require('./no-ai-attribution.cjs');
const history = require('./fixtures/attribution-history.json');

const credit = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>';
const session = 'Claude-Session: https://claude.ai/code/session_018gBJRkNQJGcw4SNsJ7AzQa';

test('removes real attribution from main commit 31f9455c, retaining all other bytes', () => {
  assert.equal(history.commit, '31f9455cd89a29ddce94f2b5efef9b1bf155dc86');
  assert.ok(history.body.includes(credit));
  assert.ok(history.body.includes(session));
  const expected = history.body.split('\n').filter((line) =>
    line !== credit && line !== session &&
    line !== 'Co-authored-by: Claude Opus 5.5 <noreply@anthropic.com>').join('\n');
  const cleaned = stripAttribution(history.body);
  assert.equal(cleaned, expected);
  assert.ok(cleaned.includes('each traced against the Hosting v1beta1 API:'));
  assert.equal((cleaned.match(/Signed-off-by:/g) || []).length, 3);
  assert.equal(stripAttribution(cleaned), cleaned);
});

test('uses every provider and form in the exact server ruleset pattern', () => {
  assert.ok(RULESET_PATTERN.startsWith('(?im)'));
  for (const provider of ['claude', 'anthropic', 'openai', 'codex', 'chatgpt', 'gemini', 'copilot', 'cursor', 'grok', 'kimi']) {
    assert.equal(stripAttribution(`Co-authored-by: ${provider} <test@example.com>`), '');
  }
  for (const provider of ['claude', 'openai', 'codex', 'chatgpt', 'gemini', 'copilot', 'cursor', 'grok', 'kimi']) {
    for (const verb of ['with', 'by']) {
      assert.equal(stripAttribution(`🤖 Generated ${verb} [${provider}](https://example.com)`), '');
    }
  }
  for (const address of ['noreply@anthropic.com', 'noreply@openai.com']) {
    assert.equal(stripAttribution(`Credit: ${address}`), '');
  }
  assert.equal(stripAttribution('CLAUDE-SESSION: a session'), '');
});

test('ordinary model mentions, human trailers and untrusted shell/Actions text stay literal', () => {
  const ordinary = [
    'Claude and Codex are supported clients.',
    'Review the Claude configuration and Codex instructions.',
    'Co-authored-by: Human Maintainer <human@example.com>',
    'Signed-off-by: Joe Amditis <6799804+jamditis@users.noreply.github.com>',
    'noreply@openaiXcom is not the matched address.',
    'A generated report can describe Claude.',
    '$(touch /tmp/attribution-injection) `echo data` ${{ secrets.GITHUB_TOKEN }}',
    '::error::this remains data',
  ].join('\r\n');
  assert.equal(stripAttribution(ordinary), ordinary);
});

test('preserves retained line endings, blank lines and missing final newline', () => {
  assert.equal(stripAttribution(`first\r\n${credit}\r\n\r\nlast`), 'first\r\n\r\nlast');
  assert.equal(stripAttribution(`first\n${session}\nlast\n`), 'first\nlast\n');
  assert.equal(stripAttribution(`first\r${credit}\rlast`), 'first\rlast');
  assert.equal(stripAttribution(''), '');
});

test('recognizes the missed review credit and named review or credit forms', () => {
  for (const model of ['Claude Opus 5.5', 'Opus', 'Sonnet', 'Haiku', 'Codex', 'GPT-6.1',
    'Gemini', 'Copilot', 'ChatGPT', 'Cursor', 'Grok', 'Kimi', 'Qwen', 'DeepSeek']) {
    for (const line of [`Independent full-diff review: ${model} (high)`,
      `- **Reviewer:** [${model}](https://example.test)`, `Reviewed by ${model}`, `Credit: ${model}`,
      `Generated with ${model}`, `Co-authored-by: ${model}`]) {
      assert.equal(hasReviewCredit(line), true, line);
    }
  }
  for (const line of ['Codex reviewed this change.', 'Claude Opus 5.5 (high) reviewed this change.',
    '### Independent full-diff review completed with Claude', 'first\r\nreview: opus\r\nlast',
    'Claude Code review: clean', 'Copilot code review: no comments',
    'Claude Opus 5.5 cross-model review: clean', 'Cross-model review (Claude Opus 5.5): clean',
    'Independent full-diff review (GPT-6.1): clean', 'Review: clean (Opus 5.5)',
    'Cross-model review (Claude Opus 5.5, high): clean',
    'Cross-model review (Claude Opus 5.5 (high)): clean',
    'Review: clean (Claude Opus 5.5, high effort)',
    'Independent full-diff review (GPT-6.1 high): clean',
    'Code review (Copilot, low): passed', 'Review: approved (Gemini (medium effort))',
    'Cross-model review ( Codex , ( xhigh effort ) ): clean',
    'Cross-model review (Claude Opus 5.5 high effort): clean']) {
    assert.equal(hasReviewCredit(line), true, line);
  }
});

test('ordinary model configuration, policy examples, human credits and neutral review records stay valid', () => {
  for (const line of ['Claude and Codex are supported clients.',
    'Review the Claude configuration and Codex instructions.', 'Claude configuration was reviewed by a maintainer.',
    'The missed line was "Independent full-diff review: Claude Opus 5.5 (high)".',
    'Credit: Human Maintainer', 'Independent full-diff review passed at high effort.',
    'Reviewed by the maintainers.', 'Set the CSS cursor property.', 'Use cursor pagination.',
    'Review: CSS cursor and cursor pagination', 'Reviewed by a maintainer for CSS cursor behavior.']) {
    assert.equal(hasReviewCredit(line), false, line);
  }
  for (const line of ['Attribution: strip leftover (Claude) trailers',
    'Code review: confirmed the (Claude configuration) loads', 'Review: fix (cursor) pagination',
    'Review: fix (cursor)', 'Review: clean (cursor, pagination)',
    'Code review (Claude configuration, high): clean',
    'Review: clean (cursor (pagination))', 'Review: clean (Claude Opus 5.5, high confidence)',
    'Review: clean (Claude Opus 5.5 (high) configuration)']) assert.equal(hasReviewCredit(line), false, line);
});

function harness(eventName, current, authorType = 'User') {
  const state = { current: { state: 'open', base: { sha: 'a'.repeat(40) }, head: { sha: 'b'.repeat(40) }, ...current },
    writes: [], failures: [], notices: [], comparisons: [], commitPages: [[]] };
  const repo = { owner: 'CenterCoopMedia', repo: 'eventrunner' };
  const get = async (params) => {
    assert.equal(params.owner, repo.owner);
    assert.equal(params.repo, repo.repo);
    return { data: { ...state.current } };
  };
  const update = async (params) => {
    state.writes.push(params);
    for (const key of ['title', 'body']) {
      if (Object.hasOwn(params, key)) state.current[key] = params[key];
    }
  };
  const compareCommitsWithBasehead = () => {};
  const github = { rest: {
    repos: { compareCommitsWithBasehead },
    issues: { get, update, getComment: get, updateComment: update },
    pulls: { get, update, getReview: get, updateReview: update, getReviewComment: get, updateReviewComment: update },
  }, paginate: async (route, params, map) => {
    assert.equal(route, compareCommitsWithBasehead);
    assert.deepEqual(params, { ...repo,
      basehead: `${state.current.base.sha}...${state.current.head.sha}`, per_page: 100 });
    state.comparisons.push(params);
    return state.commitPages.flatMap((commits) => map({ data: { url: 'https://api.github.com/compare', commits } }));
  } };
  const context = { repo, eventName, payload: {
    pull_request: { number: 123, title: 'stale', body: 'stale' },
    issue: { number: 456 }, comment: { id: 789 }, review: { id: 987 },
    sender: { type: authorType, login: 'untrusted-author' },
  } };
  const core = {
    setFailed: (message) => state.failures.push(message),
    notice: (message) => state.notices.push(message),
  };
  return { state, github, context, core };
}

for (const event of ['pull_request', 'issues', 'issue_comment', 'pull_request_review_comment', 'pull_request_review']) {
  for (const author of ['User', 'Bot']) {
    test(`${event}: cleans current text for ${author}, then makes no second edit`, async () => {
      const h = harness(event, { title: 'Support Claude and Codex', body: `Keep this.\n${credit}\nKeep that.` }, author);
      await run(h);
      assert.equal(h.state.current.body, 'Keep this.\nKeep that.');
      assert.equal(h.state.current.title, 'Support Claude and Codex');
      assert.equal(h.state.writes.length, 1);
      assert.equal(h.state.notices.length, 1);
      assert.deepEqual(h.state.failures, []);
      const write = h.state.writes[0];
      if (event === 'pull_request') assert.equal(write.pull_number, 123);
      else if (event === 'issues') assert.equal(write.issue_number, 456);
      else if (event === 'pull_request_review') {
        assert.equal(write.pull_number, 123);
        assert.equal(write.review_id, 987);
      } else assert.equal(write.comment_id, 789);
      await run(h);
      assert.equal(h.state.writes.length, 1);
      assert.equal(h.state.notices.length, 1);
    });
  }
}

test('title consisting of attribution fails while body cleanup still runs', async () => {
  const h = harness('pull_request', { title: 'Generated with Codex', body: `${credit}\nUseful.` });
  await run(h);
  assert.equal(h.state.current.title, 'Generated with Codex');
  assert.equal(h.state.current.body, 'Useful.');
  assert.ok(h.state.failures.length);
  assert.ok(!Object.hasOwn(h.state.writes[0], 'title'));
});

test('named review credits in current titles and bodies fail without silently editing them', async () => {
  for (const field of ['title', 'body']) {
    const h = harness('pull_request', { title: 'Useful title', body: 'Useful body',
      [field]: 'Independent full-diff review: Claude Opus 5.5 (high)' });
    await run(h);
    assert.deepEqual(h.state.failures, ['A named model/tool review credit remains; remove the credit line from the affected GitHub text.']);
    assert.equal(h.state.writes.length, 0);
    assert.equal(h.state.comparisons.length, 1);
  }
});

test('skips comments and reviews owned by another GitHub App', async () => {
  const body = 'Codex Review: check the scope';
  for (const event of ['issue_comment', 'pull_request_review_comment', 'pull_request_review']) {
    const h = harness(event, { body, user: { type: 'Bot', login: 'review-helper[bot]' } });
    await run(h);
    assert.deepEqual(h.state.failures, []);
    assert.deepEqual(h.state.writes, []);
    assert.deepEqual(h.state.notices, ['Skipped attribution cleanup for a comment or review owned by another GitHub App.']);
    assert.equal(h.state.current.body, body);
  }
});

test('named review credits still fail for maintainers and the workflow identity', async () => {
  const body = 'Codex Review: check the scope';
  for (const user of [{ type: 'User', login: 'maintainer' }, { type: 'Bot', login: 'github-actions[bot]' }]) {
    const h = harness('issue_comment', { body, user }, 'Bot');
    await run(h);
    assert.deepEqual(h.state.failures, ['A named model/tool review credit remains; remove the credit line from the affected GitHub text.']);
    assert.deepEqual(h.state.writes, []);
    assert.deepEqual(h.state.notices, []);
  }
});

test('checks every page of only the current PR commit range and does not print commit text', async () => {
  const h = harness('pull_request', { title: 'Useful title', body: 'Useful body' });
  h.context.payload.pull_request.base = { sha: 'c'.repeat(40) };
  h.context.payload.pull_request.head = { sha: 'd'.repeat(40) };
  const clean = { commit: { message: 'A normal signed change\n\nSigned-off-by: Human <human@example.test>' } };
  const bad = 'Cross-model review (Claude Opus 5.5 (high)): clean';
  h.state.commitPages = [Array(100).fill(clean), Array(100).fill(clean), Array(100).fill(clean),
    [{ commit: { message: `A normal subject\n\n${bad}\nuntrusted private text` } }]];
  await run(h);
  assert.deepEqual(h.state.failures, ['A PR commit message contains model/tool attribution; use git rebase -i to reword the unmerged commit.']);
  assert.equal(h.state.writes.length, 0);
  assert.equal(h.state.comparisons.length, 1);
  assert.ok(!h.state.failures.join('').includes('untrusted private text'));
  assert.ok(!h.state.failures.join('').includes(bad));
});

test('commit checks keep trailer/footer detection and surface an unreadable comparison', async () => {
  for (const message of [credit, 'Generated with Codex']) {
    const h = harness('pull_request', { title: 'Useful title', body: 'Useful body' });
    h.state.commitPages = [[{ commit: { message } }]];
    await run(h);
    assert.ok(h.state.failures.some((failure) => failure.includes('PR commit message')));
  }
  const h = harness('pull_request', { title: 'Useful title', body: 'Useful body' });
  h.github.paginate = async () => { throw Object.assign(new Error('untrusted response text'), { status: 403 }); };
  await run(h);
  assert.deepEqual(h.state.failures, ['Attribution cleanup could not complete (HTTP 403).']);
});

test('comment and review events do not read repository commit history', async () => {
  for (const event of ['issues', 'issue_comment', 'pull_request_review_comment', 'pull_request_review']) {
    const h = harness(event, { title: 'Useful title', body: 'Useful body' });
    await run(h);
    assert.deepEqual(h.state.comparisons, []);
  }
});

test('editing a closed or merged PR does not recheck its historical commits', async () => {
  for (const merged of [false, true]) {
    const h = harness('pull_request', { state: 'closed', merged, title: 'Useful title', body: 'Useful body' });
    h.state.commitPages = [[{ commit: { message: 'Independent full-diff review: Claude Opus 5.5 (high)' } }]];
    await run(h);
    assert.deepEqual(h.state.comparisons, []);
    assert.deepEqual(h.state.failures, []);
  }
});

test('empty PR/issue body is allowed; attribution-only comments/reviews receive an invisible marker', async () => {
  for (const event of ['pull_request', 'issues', 'issue_comment', 'pull_request_review_comment', 'pull_request_review']) {
    const h = harness(event, { title: 'Meaningful title', body: credit });
    await run(h);
    assert.equal(h.state.current.body, ['issues', 'pull_request'].includes(event) ? '' : '<!-- attribution removed -->');
    assert.deepEqual(h.state.failures, []);
  }
});

test('post-edit readback fails if attribution remains', async () => {
  const failures = [];
  await cleanText({
    get: async () => ({ data: { body: credit } }),
    update: async () => {}, fields: ['body'], isComment: true,
    core: { setFailed: (message) => failures.push(message), notice: () => {} },
  });
  assert.equal(failures.length, 1);
});

test('a read-only token passes clean text and names the refused edit without echoing server/user text', async () => {
  const readOnly = (h) => {
    h.github.rest.pulls.update = h.github.rest.pulls.updateReview = h.github.rest.pulls.updateReviewComment = async () => {
      throw Object.assign(new Error('untrusted response text'), { status: 403 });
    };
  };
  for (const event of ['pull_request', 'pull_request_review', 'pull_request_review_comment']) {
    const clean = harness(event, { title: 'Useful title', body: 'Useful body' });
    readOnly(clean);
    await run(clean);
    assert.deepEqual(clean.state.failures, []);
    const h = harness(event, { title: 'Useful title', body: credit });
    readOnly(h);
    await run(h);
    assert.deepEqual(h.state.failures, ['GitHub refused the cleanup edit (HTTP 403); fork and Dependabot PRs get a read-only token. Remove the attribution lines by hand.']);
    assert.deepEqual(h.state.notices, []);
  }
});

test('broad server-pattern matches are disclosed by count without logging submitted prose', async () => {
  const prose = 'The next page is generated by the Firestore query cursor';
  const h = harness('issue_comment', { body: `Keep this.\n${prose}\n${credit}` });
  await run(h);
  assert.equal(h.state.current.body, 'Keep this.\n');
  assert.deepEqual(h.state.notices, [
    'Removed 2 attribution-matching line(s) from body. Review the GitHub edit history to recover any unintended match.',
  ]);
  assert.ok(!h.state.notices.join('').includes(prose));
});

test('clean and null bodies cause no write', async () => {
  for (const body of [null, '', 'Codex and Claude configuration']) {
    const h = harness('issue_comment', { body });
    await run(h);
    assert.equal(h.state.writes.length, 0);
    assert.deepEqual(h.state.failures, []);
  }
});

test('the job condition skips only text that the cleaner would leave alone', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/no-ai-attribution.yml'), 'utf8');
  const condition = /\n {4}if: >-\n((?: {6}.*\n)+)/.exec(workflow)[1];
  const named = new Set([...condition.matchAll(/'([a-z]+)'\)/g)].map(([, word]) => word));
  assert.deepEqual([...named].sort(), MODEL_WORDS.filter((word) => word !== 'chatgpt').sort());
  // Every provider of the server ruleset is a listed word, "claude-session" by its first part.
  for (const [, words] of RULESET_PATTERN.matchAll(/\.\*\(([a-z|]+)\)/g)) {
    for (const word of words.split('|')) assert.ok(MODEL_WORDS.includes(word), word);
  }

  // The expression, run as GitHub reads it: a missing field is null and text compares without case.
  const expression = condition.replace(/github\.[\w.]+/g, (name) => `read('${name.slice('github.'.length)}')`);
  const lower = (value) => String(value ?? '').toLowerCase();
  const runs = (event_name, event) => Boolean(new Function('read', 'contains', 'endsWith', 'format', `return (${expression});`)(
    (name) => name.split('.').reduce((value, key) => value?.[key] ?? null, { event_name, event }),
    (text, word) => lower(text).includes(lower(word)),
    (text, end) => lower(text).endsWith(lower(end)),
    (pattern, ...values) => pattern.replace(/\{(\d)\}/g, (_match, index) => values[index] ?? ''),
  ));
  const user = { login: 'maintainer', type: 'User' };
  const about = { title: 'Set up Claude', body: 'Codex' };
  const events = {
    issue_comment: (body, by = user) => ({ issue: about, comment: { body, user: by } }),
    pull_request_review_comment: (body, by = user) => ({ comment: { body, user: by } }),
    pull_request_review: (body, by = user) => ({ review: { body, user: by } }),
  };
  for (const [name, event] of Object.entries(events)) {
    assert.equal(runs(name, event('Fixed in 8c49ca76. A test covers it.')), false, name);
    for (const word of MODEL_WORDS) assert.equal(runs(name, event(`Reviewed by ${word.toUpperCase()}`)), true, `${name} ${word}`);
    assert.equal(runs(name, event('Reviewed by Codex', { login: 'some-app[bot]', type: 'Bot' })), false, name);
    assert.equal(runs(name, event('Reviewed by Codex', { login: 'github-actions[bot]', type: 'Bot' })), true, name);
  }
  assert.equal(runs('pull_request_review', { review: { body: null, user } }), false, 'a review with no text');
  assert.equal(runs('issues', { issue: { title: 'Doors open late', body: null } }), false);
  assert.equal(runs('issues', { issue: { title: 'Generated by Gemini', body: null, user: { login: 'some-app[bot]' } } }), true);
  assert.equal(runs('issues', { issue: { title: 'Doors', body: 'Generated by Gemini' } }), true);
  assert.equal(runs('pull_request', { pull_request: { title: 'Doors', body: '' } }), true, 'the commits are read');
});

test('workflow fetches only trusted default-branch code and never interpolates submitted text', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/no-ai-attribution.yml'), 'utf8');
  // GitHub refuses pull_request_target on public repositories by default.
  assert.ok(/\n {2}pull_request:\n/.test(workflow));
  assert.ok(!/\n {2}pull_request_target:/.test(workflow));
  assert.ok(!workflow.includes('actions/checkout'));
  assert.ok(workflow.includes('branch: context.payload.repository.default_branch'));
  assert.ok(workflow.includes('ref: branch.commit.sha'));
  assert.ok(!workflow.includes('context.sha,'));
  const script = workflow.split('          script: |\n')[1];
  assert.ok(script);
  assert.ok(!script.includes('${{'));
  assert.ok(!workflow.includes('github.actor'));
});
