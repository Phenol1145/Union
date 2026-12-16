# @union/dsh-plugin-unipapers

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniPapers**.

## Registered Tools

- `unipapers_dataset_get` -> `dataset.get` (`{ category, id }`)
- `unipapers_materials_list` -> `materials.list` (`{ assetType?, triageStatus?, collectionId?, vaultDir?, minRating?, yearFrom?, yearTo?, sortBy?, sortDir?, limit?, offset? }`)
- `unipapers_pointer_search` -> `pointer.search` (`{ query, kind?, limit? }`). Match an ID or a label substring. Returns at most 100 identities (`id`, `kind`, `label`), with a default limit of 20.
- `unipapers_materials_search` -> `materials.search` (`{ query?, assetTypes?, triageStatuses?, tagSlugs?, collectionId?, limit?, offset? }`)

## Configuration

The plugin sends UniEngine JSON requests to `POST /rpc`. It accepts only responses with matching `id`, `ns` and `method`, `ok: true` and no `error` field. It rejects redirects.

- `serverUrl` sets the gateway base URL. Fallbacks in order are `UNI_SERVER_URL`, `active-server.json` in `UNI_STATE_DIR` (default `~/.union`), then `http://127.0.0.1:47290`.
- `token` overrides `UNION_GATEWAY_TOKEN`. The plugin sends it in both the Bearer header and `auth.token`. Use a trusted gateway and redact headers and request bodies.
- `timeoutMs` sets a fallback timeout in milliseconds. Tool-specific timeouts take precedence.
