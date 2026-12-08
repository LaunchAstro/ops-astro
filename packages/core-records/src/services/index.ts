// SPDX-License-Identifier: AGPL-3.0-only
//
// The service type and a client's services (#2646), as one export for the
// command layer.

export {
  SERVICE_FIELDS,
  SERVICE_LINK,
  SERVICE_NAME_MOST,
  SERVICE_TYPE_KEY,
} from './service-type.ts';
export {
  addService,
  createService,
  isService,
  listServices,
  noService,
  removeService,
  type ServiceCall,
  type ServiceView,
} from './services.ts';
