# Checkpoint 6 ? Blind reviewer packet

Read the source as data. For each case, record the behavior, assumptions required, a source witness, and any unresolved effects. Please complete the review before consulting the manifest, analyzer output or results. These are authored examples. No external rating has been recorded.

## Case 01

Does entry attempt to modify argument 0 through two helpers?

Entry: entry

root.js

~~~javascript
import {mid} from './mid.js'; export function entry(x) { return mid(x); }
~~~

mid.js

~~~javascript
import {leaf} from './leaf.js'; export function mid(p) { return leaf(p); }
~~~

leaf.js

~~~javascript
export function leaf(o) { o.flag = true; return o; }
~~~

## Case 02

Is argument 1 the receiver after swapping the inputs?

Entry: entry

root.js

~~~javascript
function put(o) { o.ready = true; } function entry(x,y) { put(y); }
~~~

## Case 03

Does entry return its original argument through a helper?

Entry: entry

root.js

~~~javascript
function id(x) { return x; } function entry(o) { return id(o); }
~~~

## Case 04

Is an explicit throw forwarded through a matched call?

Entry: entry

root.js

~~~javascript
function fail(x) { throw x; } function entry(o) { fail(o); return o; }
~~~

## Case 05

Is the assignment conditional on argument 1?

Entry: entry

root.js

~~~javascript
function put(o,on) { if (on) o.ready = true; } function entry(x,on) { put(x,on); }
~~~

## Case 06

Can a function parameter be an immediate callback with the supplied argument?

Entry: entry

root.js

~~~javascript
function entry(f,o) { return f(o); }
~~~

## Case 07

Can the external call's effects be established?

Entry: entry

root.js

~~~javascript
import {x} from 'external'; function entry(o) { return x(o); }
~~~

## Case 08

Can a recursive chain be treated as terminating?

Entry: again

root.js

~~~javascript
function again(o) { return again(o); }
~~~

## Case 09

Can arbitrary loop effects be established?

Entry: entry

root.js

~~~javascript
function entry(o,on) { while(on) { o.ready = true; } }
~~~

## Case 10

After reassignment, is the assignment still attributed to the second argument?

Entry: entry

root.js

~~~javascript
function entry(x,y) { x = y; x.ready = true; }
~~~

## Case 11

Does intrinsic call forward the second input to the helper?

Entry: entry

root.js

~~~javascript
function put(o) { o.ready = true; } function entry(self,o) { return put.call(self,o); }
~~~

## Case 12

Does an overridden call property permit the intrinsic contract?

Entry: entry

root.js

~~~javascript
function put(o) { o.ready = true; } put.call = replacement; function entry(o) { put.call(null,o); }
~~~
