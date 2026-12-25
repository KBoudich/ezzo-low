## Summary

- What does this PR change and why?

## Scope & Open-Core Check

- [ ] Changes in `packages/*` remain 100% MIT-licensed, functional offline/locally with zero login or paywalls, and do not import from `ee/*`
- [ ] Changes in `ee/*` (if any) respect `ee/LICENSE.md`

## Verification

- [ ] `bun run check` (lint + typecheck + MIT tests)
- [ ] `bun run test:ee` (if `ee/*` was touched)
- [ ] `bun run check:oss` (open-core boundary & license hygiene)
- [ ] Added or updated tests covering the change
