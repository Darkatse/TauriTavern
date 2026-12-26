import test from 'node:test';
import assert from 'node:assert/strict';

import { HOSTS, installHostIdentity } from './helpers/host-identity.mjs';
import { resolveEmbeddedRuntimeProfile } from '../src/tauri/main/services/embedded-runtime/embedded-runtime-profiles.js';

test('auto keeps the existing mobile profile on iOS; ios-strict is opt-in and iOS only', t => {
    let restore = installHostIdentity(HOSTS.ios);
    t.after(() => restore());

    assert.equal(resolveEmbeddedRuntimeProfile('auto').name, 'mobile-safe');
    assert.equal(resolveEmbeddedRuntimeProfile('mobile-safe').name, 'mobile-safe');
    const strict = resolveEmbeddedRuntimeProfile('ios-strict');
    assert.equal(strict.name, 'ios-strict');
    assert.equal(strict.maxActiveIframes, 4);
    assert.equal(strict.rootMargin, '0px');

    restore();
    restore = installHostIdentity(HOSTS.android);
    assert.equal(resolveEmbeddedRuntimeProfile('auto').name, 'mobile-safe');
    assert.equal(resolveEmbeddedRuntimeProfile('ios-strict').name, 'mobile-safe');

    restore();
    restore = installHostIdentity(HOSTS.windows);
    assert.equal(resolveEmbeddedRuntimeProfile('auto').name, 'compat');
});

test('unknown embedded runtime profiles fail fast', t => {
    const restore = installHostIdentity(HOSTS.ios);
    t.after(restore);
    assert.throws(() => resolveEmbeddedRuntimeProfile('ios-relaxed'), /Unsupported embedded runtime profile/);
    assert.throws(() => resolveEmbeddedRuntimeProfile('off'), /does not resolve/);
});
