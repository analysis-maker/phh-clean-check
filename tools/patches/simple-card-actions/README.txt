Patch for the Needs attention card actions (5 Dec 2026).
Applied to staging/office.html. To go live later (after Ian approves): python3 tools/patches/simple-card-actions/patch.py office.html
(patches in place; does not run make_live, leaves the live-only Today block alone). Verified it applies cleanly to live office.html.
Rollback: git revert of this PR.
