# Local browser MCP setup on Windows

A standalone guide for configuring Browser MCP and Chrome DevTools MCP in Claude Desktop and locally running Cowork sessions. These are upstream projects, not dependencies of Browser Automate.

## 1. Prerequisites and approval

Use this guide only on systems where local MCP servers, Node.js packages and the relevant browser capabilities are approved. On managed devices, ask the administrator to approve blocked components rather than changing or bypassing controls. Local Cowork sessions can use local MCP servers; cloud Cowork sessions cannot use this local configuration.

In PowerShell, check the installed tools and applicable execution policy:

```powershell
node --version
npm --version
npx --version
Get-ExecutionPolicy -List
```

Use a supported Node.js LTS release that is version 20 or newer, npm, and a current stable Chrome installation. Browser MCP supports other Chromium browsers too, but this guide assumes Chrome. If a command is denied, record the error and request approval.

Read-only browser checks: visit `chrome://management`, `chrome://policy`, and `chrome://extensions`. Confirm that local MCPs are permitted in Claude's organization/device settings, and confirm that the Browser MCP extension is allowed. Do not change managed policies.

## 2. Browser MCP

Browser MCP connects the local MCP process to an approved extension in your Chrome profile. It can interact with signed-in sites, so use an approved test profile and avoid sensitive pages.

1. Follow the [official quickstart](https://browsermcp.io/docs) to install the official extension from the Chrome Web Store, if allowed.
2. Pin the extension to the toolbar.
3. Add the Browser MCP entry from the configuration below.
4. Fully restart Claude Desktop.
5. In a local Cowork session, ask Browser MCP to open example.com and take a screenshot.
6. If the extension prompts for pairing, compare the displayed six-digit codes, approve the connection only if they match and retry the test.

Upstream package: `@browsermcp/mcp`. Claude starts the server on demand through npx. A separate server installation wizard is not required.

## 3. Chrome DevTools MCP

Chrome DevTools MCP provides browser automation, console inspection, network inspection and performance analysis. It does not require a browser extension and normally starts its own browser when needed.

1. Confirm that the package and browser automation are approved.
2. Add the Chrome DevTools entry from the configuration below.
3. Fully restart Claude Desktop.
4. Start a locally running Cowork session and ask it to open example.com, report console errors and list network requests.

Use the default separate browser instance rather than attaching to an existing sensitive browser session.

## 4. Claude Desktop configuration

On Windows the usual user configuration location is:

```text
%APPDATA%\Claude\claude_desktop_config.json
```

When local development MCP configuration is permitted, use Claude Desktop's supported configuration workflow. Back up the existing JSON first. If the file already contains an `mcpServers` object (for example, an existing Desktop Commander server), merge the two named entries into that object without deleting or duplicating existing entries.

```json
{
  "mcpServers": {
    "browsermcp": {
      "command": "npx",
      "args": ["@browsermcp/mcp@latest"]
    },
    "chrome-devtools": {
      "command": "npx",
      "args": ["-y", "chrome-devtools-mcp@latest"]
    }
  }
}
```

This is also provided in [the example JSON](browser-mcp-config.example.json). It is a reference, not a replacement for your existing configuration. JSON does not allow comments or trailing commas. In production or managed environments, substitute versions specifically reviewed and approved by your administrator instead of `@latest`.

## 5. Validation and troubleshooting

| Symptom | Check |
| --- | --- |
| Node/npm/npx unavailable | Confirm the approved Node installation and PATH. |
| PowerShell reports a signing error | Record the exact message; request the supported signed installation or an administrator-approved deployment. |
| Browser extension blocked | Ask the browser administrator to review and allowlist the official extension. |
| MCP server absent in Claude | Confirm valid JSON, restart the desktop app and check whether local MCPs are enabled by policy. |
| Browser MCP cannot connect | Confirm the approved extension is active and complete the documented pairing step. |
| Chrome DevTools cannot start Chrome | Check that Chrome is current and that browser automation is permitted. |
| Cowork cannot see local tools | Verify that the session runs locally and that local MCP access is authorized. |

Do not relax PowerShell policy, browser policy, endpoint security, or Claude organization restrictions to make the installation succeed. If blocked, stop and provide the administrator with the official package names, source links, and observed error. Do not publish actual logs, network payloads, cookies, credentials, internal URLs, or proprietary configuration in this repository.

## 6. Suggested Cowork prompt

> Read this guide. First perform only the read-only prerequisite checks and report which requirements and permissions are satisfied or unknown. If both MCPs are approved, review the upstream documentation and propose the exact configuration changes while preserving existing MCP entries. Obtain my confirmation before changing configuration or installing software. Stop and report any managed-policy restriction. Verify using example.com only and do not access authenticated sites or company data during testing.

## Official documentation

- [Browser MCP quickstart](https://browsermcp.io/docs)
- [Browser MCP client configuration](https://browsermcp.io/docs/ai-apps)
- [Browser MCP upstream repository](https://github.com/BrowserMCP/mcp)
- [Chrome DevTools MCP upstream repository](https://github.com/ChromeDevTools/chrome-devtools-mcp)
- [Chrome DevTools MCP client configuration](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/client-configurations.md)
- [Claude local MCP setup](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop)
- [Claude local versus remote MCP](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- [Claude Cowork safety](https://support.claude.com/en/articles/13364135-use-claude-cowork-safely)

Documentation reviewed December 11, 2026. Actual installation and managed-device compatibility have not been tested.
