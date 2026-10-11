# Depth-guarded braces

This is a local fork of `braces` 3.0.3, copied from the npm distribution, with
its original MIT license retained. It is **not** an upstream 3.0.4 release.
`package.json` declares this directory as a direct local dependency and resolves
every transitive `braces` dependency to it with the `$braces` override. The direct
reference keeps file resolution consistent in npm 10 and npm 11.

Upstream has no patched release for
[GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm).
Orbit adds a fixed nesting limit of 128 before either brace or parenthesis
containers enter the parser stack. An iterative guard also checks the AST
before `compile`, `expand`, or `stringify`, including direct `lib/*` imports.
It rejects cycles, non-string token values and overlarge caller-provided ASTs. Ordinary glob syntax,
range limits, escapes and public exports are retained. Patterns requiring more
than 127 nested containers now fail with `SyntaxError` / `ERR_BRACE_DEPTH`.

The upstream files are otherwise unchanged. Regression and normal-pattern tests
live in `tests/dependency-safety.test.mjs`. npm audit does not assess a local
file dependency: the tests verify the fork that micromatch actually loads as
well as the direct library paths. Remove this override when a reviewed upstream
release closes the issue and passes these tests.
