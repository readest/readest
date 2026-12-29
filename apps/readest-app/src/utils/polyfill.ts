import { v4 as uuidv4 } from 'uuid';

// Browsers leave randomUUID out on a page served over plain HTTP, such as a
// self-hosted site. Without the options, uuidv4 would call this one again.
if (typeof crypto !== 'undefined') {
  crypto.randomUUID ??= () => uuidv4({}) as `${string}-${string}-${string}-${string}-${string}`;
}

// A groupBy polyfill for foliate-js
Object.groupBy ??= (iterable, callbackfn) => {
  const obj = Object.create(null);
  let i = 0;
  for (const value of iterable) {
    const key = callbackfn(value, i++);
    if (key in obj) {
      obj[key].push(value);
    } else {
      obj[key] = [value];
    }
  }
  return obj;
};

Map.groupBy ??= (iterable, callbackfn) => {
  const map = new Map();
  let i = 0;
  for (const value of iterable) {
    const key = callbackfn(value, i++),
      list = map.get(key);
    if (list) {
      list.push(value);
    } else {
      map.set(key, [value]);
    }
  }
  return map;
};
