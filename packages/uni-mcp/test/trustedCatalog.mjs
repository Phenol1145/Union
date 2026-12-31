// Test-only integration fixture. Explicitly mount the full tool catalog in a trusted process.
import { createGatewayRemoteClient } from '@uni/gateway-client';
import { createUnionToolCatalog, UniMcpServer } from '../dist/index.js';

const serverUrl = process.env.UNION_GATEWAY_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(serverUrl ?? '') || !process.env.UNION_GATEWAY_TOKEN) {
  throw new Error('Expected the isolated engine and its synthetic owner credential');
}
const client = createGatewayRemoteClient({ serverUrl, token: process.env.UNION_GATEWAY_TOKEN });
try {
  await new UniMcpServer({ client, tools: createUnionToolCatalog() }).serveStdio().done;
} finally {
  client.dispose();
}
