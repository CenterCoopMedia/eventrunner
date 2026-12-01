# ADR 0002: Normalize theme color keys at read boundaries

## Decision

Every consumer of stored `config/theme.colors` canonicalizes a color role when it reads it. Canonical role names are the current write shape. Legacy seed aliases stay valid input. When a document holds both spellings, the canonical key wins. Consumers use the shared theme module's alias handling and do not copy the alias table.

## Why

The seed path and the admin Branding editor write the same roles under two spellings (`brandPrimary` and `primary`). A reader that accepts only one spelling shows a seeded deployment's palette in one place and fallback colors in another, for example on the public site but not in a generated PDF or the editor.

Normalizing at the read boundary keeps existing seeded documents working without a data rewrite. The next admin save writes the canonical shape, which completes the migration. One shared alias table means a new alias or role changes in one place.

## Options considered

- Rewrite stored documents to the canonical shape in a migration. Rejected: it adds a one-off data job per deployment for a problem the next admin save already fixes.
- Change the seed scripts and leave readers strict. Rejected: deployments seeded before the change would still lose their palette in strict readers.
- Let each consumer keep its own alias list. Rejected: lists drift, which is how the PDF and editor fell out of step with the site.
