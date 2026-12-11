// SPDX-License-Identifier: AGPL-3.0-only
//
// The service type and a client's services (#2646), as one export for the
// command layer, and a client's tags, kept as its services are.

export { SERVICE_LINK, SERVICE_NAME_MOST, SERVICE_TYPE_KEY } from './service-type.ts';
export {
  addService,
  createService,
  isService,
  listBusinessServices,
  listServices,
  noService,
  removeService,
  type ServiceCall,
  type ServiceView,
} from './services.ts';
export * from '../client-tags/index.ts';
