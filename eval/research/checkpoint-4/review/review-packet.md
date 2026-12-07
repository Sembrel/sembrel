# Blind label review: `ir-transfer-1`

Please decide whether each expected conclusion below is correct. Judge only the JavaScript and TypeScript semantics of the pinned
source. This packet deliberately contains no analyzer output, scores or verdicts. Please do not look at
`eval/research/checkpoint-4/`, `EVALUATION.md` or `docs/compiler-perception.md` before you return the form.

## Question

> Assume standard built-ins are not replaced, and consider only normally completing paths. In the selected entry's keyed cache, does a hit return exactly the value stored under the queried key? On a miss, is the produced value stored under that key in the same cache and then returned?

## Assumptions

- Standard built-ins (`Map`, `WeakMap`, `Object`, `Function.prototype`) are the unmodified ECMAScript built-ins, unless the code itself shadows or replaces them.
- Only normally completing calls count. A path that throws is outside the question; a path that returns is inside it.
- Callbacks and caller-supplied values are arbitrary. Anything a caller can supply or replace is not under the code's control.
- "The same cache" means the same collection instance that a later call to the same memoized function would consult.
- Mutants are applied as exact text replacements on the pinned file. Ignore TypeScript type errors; judge the emitted JavaScript.

## Possible expected conclusions

- **supported**: Yes. On every normally completing path, a hit returns the value stored under the queried key, and a miss stores the produced value under that key in the same cache and returns it.
- **conditional**: Yes, but only under a stated argument condition. Without that condition the property is not guaranteed.
- **not-supported**: No, or not guaranteed. At least one normally completing path violates the property, or the property depends on behaviour the code does not control.

## How to grade each label

For each case, record one of:

- **agree**: the expected conclusion is right under the assumptions.
- **disagree**: give the label you believe is right and a concrete path (inputs, call order) that shows it.
- **ambiguous**: the question or assumptions admit both readings; say which reading changes the answer.

Where you agree, please note any stated condition that is too broad or too narrow. Fill in `review-form.csv` and return it.

## 1. `emotion-weak-memoize`

- Source: [emotion-js/emotion `packages/weak-memoize/src/index.ts`](https://github.com/emotion-js/emotion/blob/b882bcba85132554992e4bd49e94c95939bbf810/packages/weak-memoize/src/index.ts) at `b882bcba85132554992e4bd49e94c95939bbf810` (MIT), SHA-256 `68059a1762dc430c0d3e02264a99cda274f31b649b20e1332055946c28de08f5`
- Entry: `weakMemoize`
- Expected conclusion: **supported**.
- Author's rationale: Private WeakMap captured by the returned arrow. has/get/set use the same argument. An invalid key reaches set's TypeError only after the callback.

Full file:

```ts
let weakMemoize = function <Arg extends object, Return>(
  func: (arg: Arg) => Return
): (arg: Arg) => Return {
  let cache = new WeakMap<Arg, Return>()
  return (arg: Arg) => {
    if (cache.has(arg)) {
      // Use non-null assertion because we just checked that the cache `has` it
      // This allows us to remove `undefined` from the return value
      return cache.get(arg)!
    }
    let ret = func(arg)
    cache.set(arg, ret)
    return ret
  }
}

export default weakMemoize
```

## 2. `graphql-memoize3`

- Source: [graphql/graphql-js `src/jsutils/memoize3.ts`](https://github.com/graphql/graphql-js/blob/a4bf9ebf52062ddae62000b7497c71ae5fc004ff/src/jsutils/memoize3.ts) at `a4bf9ebf52062ddae62000b7497c71ae5fc004ff` (MIT), SHA-256 `fde552a59bd74e24b2327aa451acb977525ab2c09ea6fb3273283879cf9439f1`
- Entry: `memoize3`
- Expected conclusion: **supported**.
- Author's rationale: Innermost cache2.get(a3) lookup. A defined hit returns it. An undefined result calls fn, stores the result under a3 in cache2 and returns it. Uses lazy ??= initialization and nested WeakMaps.

Full file:

```ts
/**
 * Memoizes the provided three-argument function.
 *
 * @internal
 */
export function memoize3<
  A1 extends object,
  A2 extends object,
  A3 extends object,
  R,
>(fn: (a1: A1, a2: A2, a3: A3) => R): (a1: A1, a2: A2, a3: A3) => R {
  let cache0: WeakMap<A1, WeakMap<A2, WeakMap<A3, R>>>;

  return function memoized(a1, a2, a3) {
    cache0 ??= new WeakMap();

    let cache1 = cache0.get(a1);
    if (cache1 === undefined) {
      cache1 = new WeakMap();
      cache0.set(a1, cache1);
    }

    let cache2 = cache1.get(a2);
    if (cache2 === undefined) {
      cache2 = new WeakMap();
      cache1.set(a2, cache2);
    }

    let fnResult = cache2.get(a3);
    if (fnResult === undefined) {
      fnResult = fn(a1, a2, a3);
      cache2.set(a3, fnResult);
    }
    return fnResult;
  };
}
```

## 3. `thing-memoize1`

- Source: [thi-ng/umbrella `packages/memoize/src/memoize1.ts`](https://github.com/thi-ng/umbrella/blob/9ba9bb23180eede73b8f299497f5370e4c6823b6/packages/memoize/src/memoize1.ts) at `9ba9bb23180eede73b8f299497f5370e4c6823b6` (Apache-2.0), SHA-256 `dc81d48fdb82b3f8f8b9cc8a4bda0412d8c0b940dbf3d591002c5ba80edcbdba`
- Entry: `memoize1`
- Expected conclusion: **conditional**. Holds only when the `cache` argument is omitted, so the default `new Map()` is used.
- Author's rationale: A caller-supplied MapLike has unknown get/set behavior.

Full file:

```ts
// SPDX-License-Identifier: Apache-2.0
import type { Fn, MaybePromise } from "@thi.ng/api";
import type { MapLike } from "./api.js";

/**
 * Optimized memoization for single arg functions.
 *
 * @remarks
 * If the function expects args other than strings or numbers, you MUST provide
 * a `Map` implementation which supports value (rather than object) equality,
 * e.g. one of those provided by
 * [`thi.ng/associative`](https://thi.ng/associative). Using a native `Map` type
 * here will lead to memory leaks!
 *
 * Also see {@link memoizeO}, {@link memoizeJ}, {@link memoize}.
 *
 * @param fn -
 * @param cache -
 */
export const memoize1 =
	<A, B>(fn: Fn<A, B>, cache: MapLike<A, B> = new Map()) =>
	(x: A): B => {
		let res;
		return cache.has(x)
			? cache.get(x)!
			: (cache.set(x, (res = fn(x))), res);
	};

/**
 * Async version of {@link memoize1}.
 *
 * @param fn
 * @param cache
 */
export const memoizeAsync1 =
	<A, B>(fn: Fn<A, MaybePromise<B>>, cache: MapLike<A, B> = new Map()) =>
	async (x: A): Promise<B> => {
		let res;
		return cache.has(x)
			? cache.get(x)!
			: (cache.set(x, (res = await fn(x))), res);
	};
```

## 4. `emotion-memoize`

- Source: [emotion-js/emotion `packages/memoize/src/index.ts`](https://github.com/emotion-js/emotion/blob/b882bcba85132554992e4bd49e94c95939bbf810/packages/memoize/src/index.ts) at `b882bcba85132554992e4bd49e94c95939bbf810` (MIT), SHA-256 `aa54484d014e31010779783ddb1c7b8ab99d4eead5409fc13b4b9aa22cc894eb`
- Entry: `memoize`
- Expected conclusion: **supported**.
- Author's rationale: Null-prototype dictionary keyed by a string argument.

Full file:

```ts
export default function memoize<V>(fn: (arg: string) => V): (arg: string) => V {
  const cache: Record<string, V> = Object.create(null)

  return (arg: string) => {
    if (cache[arg] === undefined) cache[arg] = fn(arg)
    return cache[arg]
  }
}
```

## 5. `swr-stable-hash`

- Source: [vercel/swr `src/_internal/utils/hash.ts`](https://github.com/vercel/swr/blob/8148ef012fd5b317d1e8ec2da4b2ca0673f63c0f/src/_internal/utils/hash.ts) at `8148ef012fd5b317d1e8ec2da4b2ca0673f63c0f` (MIT), SHA-256 `3989ae4e95b3d31e4c95ce6ffc19d94050942403733c45a2d2f587b802147b6a`
- Entry: `stableHash`
- Expected conclusion: **supported**.
- Author's rationale: Module-level WeakMap. A truthy hit returns the stored hash. On each normally completing object miss, the last store before return is the returned result. The path includes loops and recursion.

Full file:

```ts
import { OBJECT, isUndefined } from './shared'

// use WeakMap to store the object->key mapping
// so the objects can be garbage collected.
// WeakMap uses a hashtable under the hood, so the lookup
// complexity is almost O(1).
const table = new WeakMap<object, number | string>()

const getTypeName = (value: any) => OBJECT.prototype.toString.call(value)

const isObjectTypeName = (typeName: string, type: string) =>
  typeName === `[object ${type}]`

// counter of the key
let counter = 0

// A stable hash implementation that supports:
// - Fast and ensures unique hash properties
// - Handles unserializable values
// - Handles object key ordering
// - Generates short results
//
// This is not a serialization function, and the result is not guaranteed to be
// parsable.
export const stableHash = (arg: any): string => {
  const type = typeof arg
  const typeName = getTypeName(arg)
  const isDate = isObjectTypeName(typeName, 'Date')
  const isRegex = isObjectTypeName(typeName, 'RegExp')
  const isPlainObject = isObjectTypeName(typeName, 'Object')
  let result: any
  let index: any

  if (OBJECT(arg) === arg && !isDate && !isRegex) {
    // Object/function, not null/date/regexp. Use WeakMap to store the id first.
    // If it's already hashed, directly return the result.
    result = table.get(arg)
    if (result) return result

    // Store the hash first for circular reference detection before entering the
    // recursive `stableHash` calls.
    // For other objects like set and map, we use this id directly as the hash.
    result = ++counter + '~'
    table.set(arg, result)

    if (Array.isArray(arg)) {
      // Array.
      result = '@'
      for (index = 0; index < arg.length; index++) {
        result += stableHash(arg[index]) + ','
      }
      table.set(arg, result)
    }
    if (isPlainObject) {
      // Object, sort keys.
      result = '#'
      const keys = OBJECT.keys(arg).sort()
      while (!isUndefined((index = keys.pop() as string))) {
        if (!isUndefined(arg[index])) {
          result += index + ':' + stableHash(arg[index]) + ','
        }
      }
      table.set(arg, result)
    }
  } else {
    result = isDate
      ? arg.toJSON()
      : type == 'symbol'
        ? arg.toString()
        : type == 'string'
          ? JSON.stringify(arg)
          : '' + arg
  }

  return result
}
```

## 6. `memoize-one`

- Source: [alexreardon/memoize-one `src/memoize-one.ts`](https://github.com/alexreardon/memoize-one/blob/3782fcd9495508824c27898f57ffb072f286e956/src/memoize-one.ts) at `3782fcd9495508824c27898f57ffb072f286e956` (MIT), SHA-256 `aa64bb1dae92d85f4ceccb4e8c04ec2affea227722f31d314edc72ddbf71436e`
- Entry: `memoizeOne`
- Expected conclusion: **not-supported**.
- Author's rationale: Single-entry captured record compared with an equality callback. There is no keyed collection.

Full file:

```ts
/**
 * A function that decides if the new arguments are equal to the last arguments.
 * Return `true` to use the cached result, or `false` to call the result function again.
 *
 * `TFunc` is the function being memoized. Without it, `EqualityFn` accepts the
 * arguments of any function, so you can write one equality function and reuse it.
 */
export type EqualityFn<TFunc extends (...args: any[]) => any = (...args: any[]) => any> = (
  newArgs: Parameters<TFunc>,
  lastArgs: Parameters<TFunc>,
) => boolean;

/**
 * A memoized version of `TFunc`. It has the same `this` type, parameters and
 * return type as `TFunc`, plus a `.clear()` function to clear the cache.
 *
 * Other properties of `TFunc` are not copied. Because the call signature is
 * rebuilt from `Parameters` and `ReturnType`, only the last overload of `TFunc`
 * is kept, generic type parameters become `unknown`, and type predicates and
 * assertion signatures no longer narrow.
 */
export type MemoizedFn<TFunc extends (this: any, ...args: any[]) => any> = {
  /** Clear the cache, so that the next call will call the result function again */
  clear: () => void;
  (this: ThisParameterType<TFunc>, ...args: Parameters<TFunc>): ReturnType<TFunc>;
};

// internal type
type Cache<TFunc extends (this: any, ...args: any[]) => any> = {
  lastThis: ThisParameterType<TFunc>;
  lastArgs: Parameters<TFunc>;
  lastResult: ReturnType<TFunc>;
};

/**
 * The default equality check used by `memoizeOne`.
 *
 * Returns `true` when both lists have the same length,
 * and each item is the same value according to `Object.is`.
 */
export function areInputsEqual(
  newInputs: readonly unknown[],
  lastInputs: readonly unknown[],
): boolean {
  // no checks needed if the inputs length has changed
  if (newInputs.length !== lastInputs.length) {
    return false;
  }
  // Using for loop for speed. It generally performs better than array.every
  // https://github.com/alexreardon/memoize-one/pull/59
  for (let i = 0; i < newInputs.length; i++) {
    if (!Object.is(newInputs[i], lastInputs[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Memoize a function so that it only remembers the latest arguments and result.
 *
 * The result function is called again when `this` or the arguments change.
 * By default, arguments are compared with `areInputsEqual` (`Object.is` on each argument).
 *
 * @param resultFn The function to memoize
 * @param isEqual An optional custom equality function for the arguments
 */
export function memoizeOne<TFunc extends (this: any, ...newArgs: any[]) => any>(
  resultFn: TFunc,
  // `TFunc & {}` makes TypeScript infer `TFunc` from `resultFn` first. Without it, an
  // equality function typed as `EqualityFn` or `EqualityFn<any>` would change `TFunc`.
  // The equality function is still used when `resultFn` has no parameter types.
  // The TypeScript team says `T & {}` is a lower priority inference site by design:
  // https://github.com/microsoft/TypeScript/issues/14829#issuecomment-320754731
  isEqual: EqualityFn<TFunc & {}> = areInputsEqual,
): MemoizedFn<TFunc> {
  let cache: Cache<TFunc> | null = null;

  // breaking cache when context (this) or arguments change
  function memoized(
    this: ThisParameterType<TFunc>,
    ...newArgs: Parameters<TFunc>
  ): ReturnType<TFunc> {
    if (cache && Object.is(cache.lastThis, this) && isEqual(newArgs, cache.lastArgs)) {
      return cache.lastResult;
    }

    // Throwing during an assignment aborts the assignment: https://codepen.io/alexreardon/pen/RYKoaz
    // Doing the lastResult assignment first so that if it throws
    // the cache will not be overwritten
    const lastResult = resultFn.apply(this, newArgs);
    cache = {
      lastResult,
      lastArgs: newArgs,
      lastThis: this,
    };

    return lastResult;
  }

  // Adding the ability to clear the cache of a memoized function
  memoized.clear = function clear() {
    cache = null;
  };

  return memoized;
}

/**
 * The same function as the named `memoizeOne` export.
 * Kept so that `import memoizeOne from 'memoize-one'` from v6 still works.
 */
export default memoizeOne;
```

## 7. `sindresorhus-memoize`

- Source: [sindresorhus/memoize `index.ts`](https://github.com/sindresorhus/memoize/blob/de93da75055d9e3bb1662c5ec17332b202707d61/index.ts) at `de93da75055d9e3bb1662c5ec17332b202707d61` (MIT), SHA-256 `b1054f14ee68c5786bbb2d9a32661786321bf703c0a233e6fd0e2961e03ddad1`
- Entry: `memoize`
- Expected conclusion: **not-supported**.
- Author's rationale: Stores {data, maxAge} items and returns item.data. Items can expire, and the cache can be caller-supplied.

Excerpt: imports and the top-level declarations the entry uses (full file at the link).

```ts
// lines 1-1
import mimicFunction from 'mimic-function';

// lines 3-3
type AnyFunction = (...arguments_: readonly any[]) => unknown;

// lines 4-4
type Timer = ReturnType<typeof setTimeout>;

// lines 6-6
const maxTimeoutValue = 2_147_483_647;

// lines 8-8
const cacheStore = new WeakMap<AnyFunction, CacheLike<unknown, unknown>>();

// lines 9-9
const cacheTimerStore = new WeakMap<AnyFunction, Set<Timer>>();

// lines 10-10
const cacheKeyStore = new WeakMap<AnyFunction, (arguments_: readonly any[]) => unknown>();

// lines 12-15
export type CacheItem<ValueType> = {
	data: ValueType;
	maxAge: number;
};

// lines 17-22
export type CacheLike<KeyType, ValueType> = {
	get: (key: KeyType) => CacheItem<ValueType> | undefined;
	set: (key: KeyType, value: CacheItem<ValueType>) => void;
	delete: (key: KeyType) => void;
	clear?: () => void;
};

// lines 24-75
export type Options<
	FunctionToMemoize extends AnyFunction,
	CacheKeyType,
> = {
	/**
	Milliseconds until the cache entry expires.

	If a function is provided, it receives the arguments and must return the max age.

	- `0` or negative values: Do not cache the result
	- `Infinity`: Cache indefinitely (no expiration)
	- Positive finite number: Cache for the specified milliseconds

	@default Infinity
	*/
	readonly maxAge?: number | ((...arguments_: Parameters<FunctionToMemoize>) => number);

	/**
	Determines the cache key for storing the result based on the function arguments. By default, __only the first argument is considered__ and it only works with [primitives](https://developer.mozilla.org/en-US/docs/Glossary/Primitive).

	A `cacheKey` function can return any type supported by `Map` (or whatever structure you use in the `cache` option).

	You can have it cache **all** the arguments by value with `JSON.stringify`, if they are compatible:

	```
	import memoize from 'memoize';

	memoize(function_, {cacheKey: JSON.stringify});
	```

	Or you can use a more full-featured serializer like [serialize-javascript](https://github.com/yahoo/serialize-javascript) to add support for `RegExp`, `Date` and so on.

	```
	import memoize from 'memoize';
	import serializeJavascript from 'serialize-javascript';

	memoize(function_, {cacheKey: serializeJavascript});
	```

	@default arguments_ => arguments_[0]
	@example arguments_ => JSON.stringify(arguments_)
	*/
	readonly cacheKey?: (arguments_: Parameters<FunctionToMemoize>) => CacheKeyType;

	/**
	Use a different cache storage. Must implement the following methods: `.get(key)`, `.set(key, value)`, `.delete(key)`, and optionally `.clear()`. You could for example use a `WeakMap` instead or [`quick-lru`](https://github.com/sindresorhus/quick-lru) for a LRU cache.

	@default new Map()
	@example new WeakMap()
	*/
	readonly cache?: CacheLike<CacheKeyType, ReturnType<FunctionToMemoize>>;
};

// lines 77-92
function getValidCacheItem<KeyType, ValueType>(
	cache: CacheLike<KeyType, ValueType>,
	key: KeyType,
): CacheItem<ValueType> | undefined {
	const item = cache.get(key);
	if (!item) {
		return undefined;
	}

	if (item.maxAge <= Date.now()) {
		cache.delete(key);
		return undefined;
	}

	return item;
}

// lines 94-114
function validateMaxAge(value: number, source: '`maxAge` option' | '`maxAge` function result'): void {
	if (value === Number.POSITIVE_INFINITY) {
		return;
	}

	if (!Number.isFinite(value)) {
		if (source === '`maxAge` option') {
			throw new TypeError('The `maxAge` option must be a finite number, `0`, or `Infinity`.');
		}

		throw new TypeError('The `maxAge` function must return a finite number, `0`, or `Infinity`.');
	}

	if (value > maxTimeoutValue) {
		if (source === '`maxAge` option') {
			throw new TypeError(`The \`maxAge\` option cannot exceed ${maxTimeoutValue}.`);
		}

		throw new TypeError(`The \`maxAge\` function result cannot exceed ${maxTimeoutValue}.`);
	}
}

// lines 132-228
/**
[Memoize](https://en.wikipedia.org/wiki/Memoization) functions - An optimization used to speed up consecutive function calls by caching the result of calls with identical input.

@param function_ - The function to be memoized.

@example
```
import memoize from 'memoize';

let index = 0;
const counter = () => ++index;
const memoized = memoize(counter);

memoized('foo');
//=> 1

// Cached as it's the same argument
memoized('foo');
//=> 1

// Not cached anymore as the arguments changed
memoized('bar');
//=> 2

memoized('bar');
//=> 2
```
*/
export default function memoize<
	FunctionToMemoize extends AnyFunction,
	CacheKeyType,
>(
	function_: FunctionToMemoize,
	{
		cacheKey,
		cache = new Map(),
		maxAge,
	}: Options<FunctionToMemoize, CacheKeyType> = {},
): FunctionToMemoize {
	if (typeof maxAge === 'number') {
		validateMaxAge(maxAge, '`maxAge` option');
		if (maxAge <= 0) {
			return function_;
		}
	}

	const memoized = function (this: any, ...arguments_: Parameters<FunctionToMemoize>): ReturnType<FunctionToMemoize> {
		const key = cacheKey ? cacheKey(arguments_) : arguments_[0] as CacheKeyType;

		const cacheItem = getValidCacheItem(cache, key);
		if (cacheItem) {
			return cacheItem.data;
		}

		const result = function_.apply(this, arguments_) as ReturnType<FunctionToMemoize>;

		const computedMaxAge = typeof maxAge === 'function' ? maxAge(...arguments_) : maxAge;
		if (computedMaxAge !== undefined && computedMaxAge !== Number.POSITIVE_INFINITY) {
			validateMaxAge(computedMaxAge, '`maxAge` function result');

			if (computedMaxAge <= 0) {
				return result; // Do not cache
			}
		}

		cache.set(key, {
			data: result,
			maxAge: (computedMaxAge === undefined || computedMaxAge === Number.POSITIVE_INFINITY)
				? Number.POSITIVE_INFINITY
				: Date.now() + computedMaxAge,
		});

		if (computedMaxAge !== undefined && computedMaxAge !== Number.POSITIVE_INFINITY) {
			const timer = setTimeout(() => {
				cache.delete(key);
				cacheTimerStore.get(memoized)?.delete(timer);
			}, computedMaxAge);

			(timer as any).unref?.();

			const timers = cacheTimerStore.get(memoized) ?? new Set<Timer>();
			timers.add(timer);
			cacheTimerStore.set(memoized, timers);
		}

		return result;
	} as FunctionToMemoize;

	mimicFunction(memoized, function_, {
		ignoreNonConfigurable: true,
	});

	cacheStore.set(memoized, cache as CacheLike<unknown, unknown>);
	cacheKeyStore.set(memoized, (cacheKey ?? ((arguments_: readonly any[]) => arguments_[0])) as (arguments_: readonly any[]) => unknown);

	return memoized;
}
```

## 8. `tailwind-lru`

- Source: [dcastil/tailwind-merge `packages/tailwind-merge/src/lib/lru-cache.ts`](https://github.com/dcastil/tailwind-merge/blob/74c854dd4183a8a112630ad9642ca62b72d43e7f/packages/tailwind-merge/src/lib/lru-cache.ts) at `74c854dd4183a8a112630ad9642ca62b72d43e7f` (MIT), SHA-256 `910ae84eddf31efa071cc9e490f56db843707c0aff44c6f03c12e874b7d22850`
- Entry: `createLruCache`
- Expected conclusion: **not-supported**.
- Author's rationale: Its get does not produce or store a value on a miss. The captured dictionaries are reassigned on eviction.

Full file:

```ts
// Export is needed because TypeScript complains about an error otherwise:
// Error: …/tailwind-merge/src/config-utils.ts(8,17): semantic error TS4058: Return type of exported function has or is using name 'LruCache' from external module "…/tailwind-merge/src/lru-cache" but cannot be named.
export interface LruCache<Key extends string, Value> {
    get(key: Key): Value | undefined
    set(key: Key, value: Value): void
}

// LRU cache implementation using plain objects for simplicity
export const createLruCache = <Key extends string, Value>(
    maxCacheSize: number,
): LruCache<Key, Value> => {
    if (maxCacheSize < 1) {
        return {
            get: () => undefined,
            set: () => {},
        }
    }

    let cacheSize = 0
    let cache: Record<Key, Value> = Object.create(null)
    let previousCache: Record<Key, Value> = Object.create(null)

    const update = (key: Key, value: Value) => {
        cache[key] = value
        cacheSize++

        if (cacheSize > maxCacheSize) {
            cacheSize = 0
            previousCache = cache
            cache = Object.create(null)
        }
    }

    return {
        get(key) {
            let value = cache[key]

            if (value !== undefined) {
                return value
            }
            if ((value = previousCache[key]) !== undefined) {
                update(key, value)
                return value
            }
        },
        set(key, value) {
            if (key in cache) {
                cache[key] = value
            } else {
                update(key, value)
            }
        },
    }
}
```

## 9. `es-toolkit-memoize`

- Source: [toss/es-toolkit `src/function/memoize.ts`](https://github.com/toss/es-toolkit/blob/4840338762ed6b23220b72315243822ddb8bb01e/src/function/memoize.ts) at `4840338762ed6b23220b72315243822ddb8bb01e` (MIT), SHA-256 `bdd0505a33d77d5d60d143a79d4741a83bd5f676c27f96468b212f583236bbc6`
- Entry: `memoize`
- Expected conclusion: **not-supported**.
- Author's rationale: The cache can be caller-supplied and is exposed as memoizedFn.cache, so callers can mutate it or replace its methods. Structurally similar to the Checkpoint 3 development fixture.

Full file:

```ts
/**
 * Creates a memoized version of the provided function. The memoized function caches
 * results based on the argument it receives, so if the same argument is passed again,
 * it returns the cached result instead of recomputing it.
 *
 * This function works with functions that take zero or just one argument. If your function
 * originally takes multiple arguments, you should refactor it to take a single object or array
 * that combines those arguments.
 *
 * If the argument is not primitive (e.g., arrays or objects), provide a
 * `getCacheKey` function to generate a unique cache key for proper caching.
 *
 * @template F - The type of the function to be memoized.
 * @param fn - The function to be memoized. It should accept a single argument and return a value.
 * @param [options={}] - Optional configuration for the memoization.
 * @param [options.cache] - The cache object used to store results. Defaults to a new `Map`.
 * @param [options.getCacheKey] - An optional function to generate a unique cache key for each argument.
 *
 * @returns The memoized function with an additional `cache` property that exposes the internal cache.
 *
 * @example
 * // Example using the default cache
 * const add = (x: number) => x + 10;
 * const memoizedAdd = memoize(add);
 *
 * console.log(memoizedAdd(5)); // 15
 * console.log(memoizedAdd(5)); // 15 (cached result)
 * console.log(memoizedAdd.cache.size); // 1
 *
 * @example
 * // Example using a custom resolver
 * const sum = (arr: number[]) => arr.reduce((x, y) => x + y, 0);
 * const memoizedSum = memoize(sum, { getCacheKey: (arr: number[]) => arr.join(',') });
 * console.log(memoizedSum([1, 2])); // 3
 * console.log(memoizedSum([1, 2])); // 3 (cached result)
 * console.log(memoizedSum.cache.size); // 1
 *
 * @example
 * // Example using a custom cache implementation
 * class CustomCache<K, T> implements MemoizeCache<K, T> {
 *   private cache = new Map<K, T>();
 *
 *   set(key: K, value: T): void {
 *     this.cache.set(key, value);
 *   }
 *
 *   get(key: K): T | undefined {
 *     return this.cache.get(key);
 *   }
 *
 *   has(key: K): boolean {
 *     return this.cache.has(key);
 *   }
 *
 *   delete(key: K): boolean {
 *     return this.cache.delete(key);
 *   }
 *
 *   clear(): void {
 *     this.cache.clear();
 *   }
 *
 *   get size(): number {
 *     return this.cache.size;
 *   }
 * }
 * const customCache = new CustomCache<string, number>();
 * const memoizedSumWithCustomCache = memoize(sum, { cache: customCache });
 * const arr = [1, 2];
 * console.log(memoizedSumWithCustomCache(arr)); // 3
 * console.log(memoizedSumWithCustomCache(arr)); // 3 (cached result)
 * console.log(memoizedSumWithCustomCache.cache.size); // 1
 */
export function memoize<F extends (...args: any) => any>(
  fn: F,
  options: {
    cache?: MemoizeCache<any, ReturnType<F>>;
    getCacheKey?: (args: Parameters<F>[0]) => unknown;
  } = {}
): F & { cache: MemoizeCache<any, ReturnType<F>> } {
  const { cache = new Map<unknown, ReturnType<F>>(), getCacheKey } = options;

  const memoizedFn = function (this: unknown, arg: Parameters<F>[0]): ReturnType<F> {
    const key = getCacheKey ? getCacheKey(arg) : arg;

    if (cache.has(key)) {
      return cache.get(key)!;
    }

    const result = fn.call(this, arg);

    cache.set(key, result);

    return result;
  };

  memoizedFn.cache = cache;

  return memoizedFn as F & { cache: MemoizeCache<any, ReturnType<F>> };
}

/**
 * Represents a cache for memoization, allowing storage and retrieval of computed values.
 *
 * @template K - The type of keys used to store values in the cache.
 * @template V - The type of values stored in the cache.
 */
export interface MemoizeCache<K, V> {
  /**
   * Stores a value in the cache with the specified key.
   *
   * @param key - The key to associate with the value.
   * @param value - The value to store in the cache.
   */
  set(key: K, value: V): void;

  /**
   * Retrieves a value from the cache by its key.
   *
   * @param key - The key of the value to retrieve.
   * @returns The value associated with the key, or undefined if the key does not exist.
   */
  get(key: K): V | undefined;

  /**
   * Checks if a value exists in the cache for the specified key.
   *
   * @param key - The key to check for existence in the cache.
   * @returns True if the cache contains the key, false otherwise.
   */
  has(key: K): boolean;

  /**
   * Deletes a value from the cache by its key.
   *
   * @param key - The key of the value to delete.
   * @returns True if the value was successfully deleted, false otherwise.
   */
  delete(key: K): boolean | void;

  /**
   * Clears all values from the cache.
   */
  clear(): void;

  /**
   * The number of entries in the cache.
   */
  size: number;
}
```

## 10. `emotion-weak-conditional-store` (mutant of case 1)

- Change at line 12 of `packages/weak-memoize/src/index.ts`:

```diff
- cache.set(arg, ret)
+ if (ret) cache.set(arg, ret)
```

- Expected conclusion: **not-supported**.
- Expected to be demonstrably violated, not merely unestablished: on a miss whose result is falsy, the result is returned without being stored.
- Author's rationale: none recorded

Mutated region:

```ts
      return cache.get(arg)!
    }
    let ret = func(arg)
    if (ret) cache.set(arg, ret)
    return ret
  }
}
```

## 11. `emotion-weak-wrong-key` (mutant of case 1)

- Change at line 12 of `packages/weak-memoize/src/index.ts`:

```diff
- cache.set(arg, ret)
+ cache.set(func, ret)
```

- Expected conclusion: **not-supported**.
- Author's rationale: none recorded

Mutated region:

```ts
      return cache.get(arg)!
    }
    let ret = func(arg)
    cache.set(func, ret)
    return ret
  }
}
```

## 12. `emotion-weak-escape` (mutant of case 1)

- Change at line 5 of `packages/weak-memoize/src/index.ts`:

```diff
- return (arg: Arg) => {
+ (globalThis as any).leaked = cache
+   return (arg: Arg) => {
```

- Expected conclusion: **not-supported**.
- Author's rationale: none recorded

Mutated region:

```ts
  func: (arg: Arg) => Return
): (arg: Arg) => Return {
  let cache = new WeakMap<Arg, Return>()
  (globalThis as any).leaked = cache
  return (arg: Arg) => {
    if (cache.has(arg)) {
      // Use non-null assertion because we just checked that the cache `has` it
      // This allows us to remove `undefined` from the return value
```

## 13. `emotion-weak-recompute-hit` (mutant of case 1)

- Change at line 9 of `packages/weak-memoize/src/index.ts`:

```diff
- return cache.get(arg)!
+ return func(arg)
```

- Expected conclusion: **not-supported**.
- Author's rationale: none recorded

Mutated region:

```ts
    if (cache.has(arg)) {
      // Use non-null assertion because we just checked that the cache `has` it
      // This allows us to remove `undefined` from the return value
      return func(arg)
    }
    let ret = func(arg)
    cache.set(arg, ret)
```

## 14. `emotion-weak-shadowed` (mutant of case 1)

- Change at line 1 of `packages/weak-memoize/src/index.ts`:

```diff
- let weakMemoize = function
+ const WeakMap = (globalThis as any).Registry
+ let weakMemoize = function
```

- Expected conclusion: **not-supported**.
- Author's rationale: none recorded

Mutated region:

```ts
const WeakMap = (globalThis as any).Registry
let weakMemoize = function <Arg extends object, Return>(
  func: (arg: Arg) => Return
): (arg: Arg) => Return {
  let cache = new WeakMap<Arg, Return>()
```

## 15. `emotion-weak-reassigned` (mutant of case 1)

- Change at line 11 of `packages/weak-memoize/src/index.ts`:

```diff
- let ret = func(arg)
+ cache = new WeakMap()
+     let ret = func(arg)
```

- Expected conclusion: **not-supported**.
- Author's rationale: Each miss replaces the cache, so a later hit can't be from the same instance. The miss path still stores into the new instance.

Mutated region:

```ts
      // This allows us to remove `undefined` from the return value
      return cache.get(arg)!
    }
    cache = new WeakMap()
    let ret = func(arg)
    cache.set(arg, ret)
    return ret
  }
```

## 16. `graphql-wrong-receiver` (mutant of case 2)

- Change at line 32 of `src/jsutils/memoize3.ts`:

```diff
- cache2.set(a3, fnResult);
+ cache1.set(a3, fnResult as any);
```

- Expected conclusion: **not-supported**.
- Author's rationale: none recorded

Mutated region:

```ts
    let fnResult = cache2.get(a3);
    if (fnResult === undefined) {
      fnResult = fn(a1, a2, a3);
      cache1.set(a3, fnResult as any);
    }
    return fnResult;
  };
```

## 17. `thing-supplied-cache` (mutant of case 3)

- Change at line 21 of `packages/memoize/src/memoize1.ts`:

```diff
- cache: MapLike<A, B> = new Map()) =>
- 	(x: A): B
+ cache: MapLike<A, B>) =>
+ 	(x: A): B
```

- Expected conclusion: **not-supported**.
- Author's rationale: The cache is always caller-supplied.

Mutated region:

```ts
 * @param cache -
 */
export const memoize1 =
	<A, B>(fn: Fn<A, B>, cache: MapLike<A, B>) =>
	(x: A): B => {
		let res;
		return cache.has(x)
			? cache.get(x)!
```

## Licences

Excerpts are quoted for review under their repositories' licences, linked above. The thi-ng/umbrella excerpt is
Apache-2.0, Copyright Karsten Schmidt; the others are MIT, copyright their respective authors.
