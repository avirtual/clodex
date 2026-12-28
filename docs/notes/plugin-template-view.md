# plugin-template-view.js

## underAncestor

A template folder replaced by a plain file or a dangling link leaves `realPathOf` null, so both the asked path and the configured folder are compared under their nearest resolvable ancestor. `isPluginTemplate` still resolves with `realPathOf` alone: plugin templates have that gap.
