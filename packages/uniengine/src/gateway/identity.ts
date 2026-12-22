import type { UniGateway } from './index.js';

export interface ServiceIdentity {
  id: string;
  displayName: string;
}

export interface GatewayIdentity {
  /** Legacy wire value used by existing health checks. */
  service: string;
  serviceId: string;
  displayName: string;
  services: ServiceIdentity[];
  version: string;
}

/** A service is listed only when its implementation is mounted on this gateway. */
export function getGatewayIdentity(gateway: UniGateway): GatewayIdentity {
  const entry = { id: 'unigateway', displayName: 'UniGateway' };
  const services = [entry];
  if (gateway.services.kernels) {
    services.push({ id: 'unidataengine', displayName: 'UniDataEngine' });
  }
  return {
    service: 'uniengine-gateway',
    serviceId: entry.id,
    displayName: entry.displayName,
    services,
    version: '0.1.0',
  };
}
