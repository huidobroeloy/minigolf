/** Copy every method (and getter) of each source class onto target.prototype, refusing duplicates. */
export function mixin(target, ...sources) {
  for (const src of sources) {
    for (const key of Object.getOwnPropertyNames(src.prototype)) {
      if (key === 'constructor') continue;
      if (Object.prototype.hasOwnProperty.call(target.prototype, key)) throw new Error(`mixin: ${target.name}.${key} defined twice`);
      Object.defineProperty(target.prototype, key, Object.getOwnPropertyDescriptor(src.prototype, key));
    }
  }
}
