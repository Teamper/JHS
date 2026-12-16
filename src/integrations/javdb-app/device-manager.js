// @ts-check
/*! Device manager adapted from FlanChanXwO/javdb-cli (64886ce)
 * internal/javdb/appapi/device/manager.go
MIT License

Copyright (c) 2026 FlanChanXwO

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
 */
import { LifecycleScope } from "../../core/lifecycle-scope.js";

/** @typedef {import("../../core/lifecycle-scope.js").LifecycleScope} Scope */
/** @typedef {{id:string, secret:string}} Device */
/** @typedef {{device():Promise<Device|null>,saveDevice(device:Device,assertActive:()=>void):Promise<void>}} DeviceStore */

/** @param {Device} value @param {Device|undefined} other */
function same(value, other) {
    return value.id === other?.id && value.secret === other.secret;
}

/** @param {DeviceStore} store @param {(scope:Scope,stale?:Device)=>Promise<Device>} register */
export function createDeviceManager(store, register) {
    /** @type {Device|undefined} */
    let session;
    /** @type {Device|undefined} */
    let stale;
    /** @type {{promise:Promise<Device>, scope:Scope, consumers:number} | undefined} */
    let pending;

    /** @param {Scope} owner */
    async function loadOrRegister(owner) {
        // Another tab may have renewed the device while this request waited for the lock.
        const cached = await store.device();
        owner.assertActive();
        if (cached && !same(cached, stale)) return cached;
        const device = await register(owner, stale);
        owner.assertActive();
        if (!device?.id || !device.secret || same(device, stale)) throw new Error("设备登记未返回有效的新凭证");
        await store.saveDevice(device, () => owner.assertActive());
        return device;
    }

    /** @param {Scope} [scope] */
    async function acquire(scope) {
        scope?.assertActive();
        if (session) return session;
        if (!pending) {
            const owner = new LifecycleScope("javdb-app-device");
            const obtain = () => loadOrRegister(owner);
            const lock = globalThis.navigator?.locks;
            const registration = lock ? Promise.resolve(lock.request("jhs-app-device", { signal: owner.signal }, obtain)) : obtain();
            const promise = registration.then(device => {
                owner.assertActive();
                stale = undefined;
                return session = device;
            }).finally(() => {
                if (pending?.scope === owner) pending = undefined;
                owner.dispose();
            });
            pending = { scope: owner, promise, consumers: 0 };
        }
        const shared = pending;
        shared.consumers++;
        let abort = () => {};
        try {
            if (!scope) return await shared.promise;
            const cancelled = /** @type {Promise<never>} */ (new Promise((_, reject) => {
                abort = () => reject(new DOMException("请求已取消", "AbortError"));
                scope.signal.addEventListener("abort", abort, { once: true });
            }));
            return await Promise.race([shared.promise, cancelled]);
        } finally {
            scope?.signal.removeEventListener("abort", abort);
            if (--shared.consumers === 0 && pending === shared) {
                pending = undefined;
                shared.scope.dispose();
            }
        }
    }

    /** @param {Device} device */
    function invalidate(device) {
        if (!same(device, session)) return;
        stale = device;
        session = undefined;
    }

    return { acquire, invalidate };
}
