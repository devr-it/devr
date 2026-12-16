/*
 * The package ships declarations, but only behind its "node" and "browser"
 * export conditions, which tsc's bundler resolution does not select; this
 * points the bare import at them.
 */
declare module 'istextorbinary' {
  type Shipped = typeof import('../node_modules/istextorbinary/edition-types/index.js');

  export const getEncoding: Shipped['getEncoding'];
}
