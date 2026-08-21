/**
 * @tina4stack/ultipa — a thin gRPC client for the Ultipa (gqldb) graph database.
 *
 * Used by Tina4's graph data layer, and usable standalone:
 *
 *     import { UltipaClient } from '@tina4stack/ultipa';
 *     const db = UltipaClient.fromUrl('ultipa://admin:pass@host:60061/mygraph');
 *     for (const row of await db.query('MATCH (n) RETURN n LIMIT 10')) {
 *       console.log(row);
 *     }
 *     db.close();
 */
export { UltipaClient, UltipaResult, DEFAULT_PORT } from './client.js';
export { UltipaError, UltipaConnectError } from './errors.js';
export { PropertyType, encode, decode } from './codec.js';

export const version = '0.1.0';
