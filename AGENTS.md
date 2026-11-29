# Workspace Agent Rules — ANA Clothing Inventory System

## Sidebar Version Bump on GitHub Push

Whenever you are about to **push changes to GitHub** (`git push`), you **must** automatically bump the version displayed in the bottom-left corner of the sidebar — without waiting for the user to remind you.

### Strict Trigger Rule
- **Push to GitHub only:** Bump the version **only** right before running `git push` to GitHub.
- **Keep still locally:** Do **not** bump the version during normal local edits, local dev/testing, or local-only work that is not being pushed to GitHub. The version must remain unchanged until a push is actually performed.

### Where to Update
1. `ana-clothing-inventory/src/ui/layout/Sidebar.tsx` — the sidebar footer string `Version X.Y.Z`.
2. `ana-clothing-inventory/package.json` — keep `"version": "X.Y.Z"` in sync with the sidebar footer.

### Versioning Scheme (`MAJOR.MINOR.PATCH`)
- **Patch (`0.1.0` → `0.1.1`):** Bug fixes, UI polish, icon updates, refactors, performance tweaks, or chores.
- **Minor (`0.1.x` → `0.2.0`):** New user-facing features, new analytics/report capabilities, or workflow additions.
- **Major (`0.x.y` → `1.0.0`):** Breaking changes or full production milestones (only when explicitly requested by the user).

### Required Steps Before `git push`
1. Check the current version in `ana-clothing-inventory/src/ui/layout/Sidebar.tsx`.
2. Bump the version once for the push according to the scheme above.
3. Update both `ana-clothing-inventory/src/ui/layout/Sidebar.tsx` and `ana-clothing-inventory/package.json`.
4. Include the version update in the commit being pushed (or a final bump commit right before `git push`).
5. Push to GitHub and mention the new version number in your reply.
