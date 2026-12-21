# nodejs org

Applies to repos in the `nodejs` GitHub org (`nodejs/node`, `nodejs/undici`, …). Each repo's own `AGENTS.md`, `CONTRIBUTING.md`, and `doc/contributing/` are authoritative.

## `nodejs/node`

- **Commit trailers:** the `Assisted-by` trailer from the Git rules, followed by my DCO sign-off. nodejs requires the sign-off on every commit:
  ```text
  Assisted-by: <model> <model email>
  Signed-off-by: Ethan Arrowood <ethan@arrowood.dev>
  ```
  `<model>` and `<model email>` are the running tool's values from Per-tool settings in the Git rules, so the attribution names the model that helped. For example, Claude Opus 5.5 in Claude Code:
  ```text
  Assisted-by: Claude Opus 5.5 <noreply@anthropic.com>
  Signed-off-by: Ethan Arrowood <ethan@arrowood.dev>
  ```
  Generate the sign-off with `git commit -s`, or add it by hand when the commit is made another way. Name the model even though the project's [AI use policy](https://github.com/nodejs/node/blob/main/doc/contributing/ai-guidelines.md#naming-ai-tools-in-disclosures) recommends anonymizing it: collaborators broadly keep the name so the record shows which model was used.
- **Disclose AI use in the PR description too.** The Posting rules' footer is the disclosure. The policy also asks what I did to verify the change, so include that.
- **Which `node`:** to run the project's code or tests, use the container's `out/Release/node` (`devc.sh run out/Release/node …`), not the fnm version from the Node.js runtime rule. Use fnm's Node only for tooling outside the build.
- See the `nodejs-contribute` skill for the build/test/commit/land workflow.

### Build in the devcontainer

Configure, build, and test inside the official `nodejs/devcontainer:nightly` image, through the `nodejs-contribute` skill's `devc.sh`. Don't build on the host.

- Fall back to a host build (`build-node.sh`) only when I ask, or when the container can't do the job, for example a macOS-only bug or no container engine. Say when you fall back and why.
- Keep credentials on the host. Don't mount `~/.ssh`, tokens, or other secrets into the container. Run `git push`, `gh`, `ncu-ci`, and anything else that talks to GitHub on the host.
- The container isn't CI. Its build uses `--debug-node`, so `DCHECK`s fire that CI compiles out. Check a crash against `main` in the same container before blaming a PR.
- Ask before pulling a new image (about 10 GB), and before removing containers or volumes. They hold build caches that take minutes to rebuild.
