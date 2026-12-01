# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 2.0.x   | Yes       |
| 1.x     | No        |
| < 1.0   | No        |

## Security Guarantees

- **Zero code execution on token/config imports**: `kiku import` parses Figma Variables JSON, W3C DTCG JSON, CSS custom properties, Tailwind v4 `@theme`, and Tailwind v3 `tailwind.config.{js,ts}` strictly via JSON/regex/TypeScript AST without evaluating arbitrary user code.
- **Offline XSS-escaped HTML reports**: `--report-html` and `kiku playground` escape all dynamic strings (`&`, `<`, `>`, `"`, `'`) and emit self-contained local HTML with zero external network requests.
- **Mutation blocking during runtime probing**: `KikuOracleEngine.verify()` intercepts non-GET/HEAD requests and WebSocket upgrades during interactive probing so state-crawl exploration cannot trigger unintended writes.
- **Strict zero external runtime dependency surface**: core packages depend only on `typescript` (`playwright-core` is an optional lazy-loaded peer dependency for browser verification only).

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories rather than opening a public issue. Include reproduction steps, affected version, and impact. We aim to acknowledge reports within 48 hours.
