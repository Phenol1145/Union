# @union/dsh-plugin-unipapers

Native `@deepseek-ai/dsh` Cordis tool plugin for **UniPapers**.

## Registered Tools

- `unipapers_dataset_get` -> `dataset.get` (`{ category, id }`)
- `unipapers_materials_list` -> `materials.list` (`{ assetType?, triageStatus?, collectionId?, vaultDir?, minRating?, yearFrom?, yearTo?, sortBy?, sortDir?, limit?, offset? }`)
- `unipapers_pointer_search` -> `pointer.search` (`{ query, kind?, limit? }`)
- `unipapers_materials_search` -> `materials.search` (`{ query?, assetTypes?, triageStatuses?, tagSlugs?, collectionId?, limit?, offset? }`)

## Configuration

- `serverUrl`: UniEngine Gateway base URL (fallback: `UNI_SERVER_URL` -> `~/.union/active-server.json` -> `http://127.0.0.1:47290`)
- `token`: Optional Bearer token (fallback: `UNION_GATEWAY_TOKEN`)
- `timeoutMs`: Optional default RPC timeout in milliseconds
