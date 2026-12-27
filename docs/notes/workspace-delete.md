# workspace-delete.js

## deleteWorkspaceDetail

The confirm copy shared by the tray menu, the Window menu and the
`workspace:delete` handler. It takes both populations: `running` (the live map)
and `saved` (archived or saved records, which the live map cannot see); counting
only the first calls a workspace full of archived conversations empty.

## workspaceCountSuffix

It counts both populations so an archived-only workspace does not render bare.
The two are disjoint (`savedForWorkspace` excludes the live map), so they sum.
