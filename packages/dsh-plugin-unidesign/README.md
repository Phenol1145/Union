# @union/dsh-plugin-unidesign

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniDesign**.

## Registered Tools

- `unidesign_file_list` -> `design.fileList` (`{}`)
- `unidesign_tokens_list` -> `design.tokensList` (`{ fileId? }`)
- `unidesign_board_list` -> `design.boardList` (`{ fileId?, pageId? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
