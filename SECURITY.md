# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |
| < 0.1   | No        |

## Security Guarantees

- **Zero code execution on token/config imports**: `kiku import` parses Figma Variables JSON, W3C DTCG JSON, CSS custom properties, Tailwind v4 `@theme`, and Tailwind v3 `tailwind.config.{js,ts}` strictly via JSON/regex/TypeScript AST without evaluating arbitrary user code.
- **Offline XSS-escaped HTML reports**: `--report-html` and `kiku playground` escape all dynamic strings (`&`, `<`, `>`, `"`, `'`) and emit self-contained local HTML with zero external network requests.
- **Mutation precautions during runtime probing**: `KikuOracleEngine.verify()` disables service workers in the verifier and its observer. On the pages it probes, it intercepts HTTP methods other than GET, HEAD, and OPTIONS during interactive probing and suppresses page WebSocket sends. The `always` HTTP mode also applies during the initial page load. This is a precaution, not an isolation boundary. Use a disposable environment and account when writes would be unsafe. Sites that require a service worker to render may not behave as they do in a normal browser.
- **Strict zero external runtime dependency surface**: core packages depend only on `typescript` (`playwright-core` is an optional lazy-loaded peer dependency for browser verification only).

## Trust Boundaries

- **Project contracts are executable code**: unlike token imports, `kiku.contract.ts` is transpiled and imported at load time, which executes its top-level code and can execute code from its imports. Do not run Kiku's LSP, MCP server, or GitHub Action on untrusted repositories. Do not use Kiku in a `pull_request_target` workflow. Use `pull_request` and least-privilege permissions for trusted repositories, without granting fork PRs secrets or write access.

## Reporting a Vulnerability

Please report security issues privately via [GitHub Security Advisories](https://github.com/sakimyto/kiku/security/advisories/new) rather than opening a public issue. Include reproduction steps, affected version, and impact. We aim to acknowledge reports within 48 hours.
