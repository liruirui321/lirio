import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLirioServer, seedDemoUser, validateProductionConfig } from './index.mjs';
import { creditUserBalance, deductUserBalance } from './db.mjs';
import { calculateChatCostUnits, calculateTtsCostUnits } from './pricing.mjs';

process.env.LIRIO_MOCK_AI = '1';
process.env.LIRIO_JWT_SECRET = 'lirio-test-jwt-secret-key-at-least-32-bytes-long-2026';
process.env.LIRIO_RL_REG_PER_DAY = '50';

const { server, db } = createLirioServer({ dbPath: ':memory:' });

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

async function req(method, path, body, token) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  return { status: res.status, json };
}

try {
  // 1. Register creates user + ¥0.50 (5000 units) welcome credit + 1 bonus ledger row
  const reg = await req('POST', '/api/auth/register', {
    email: 'learner@lirio.app',
    password: 'password123',
    name: 'Cherry',
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.user.balanceUnits, 5000);
  assert.equal(reg.json.user.tier, 'pro_trial');
  assert.equal(reg.json.ledger.length, 1);
  assert.equal(reg.json.ledger[0].kind, 'bonus');
  assert.ok(reg.json.ledger[0].note.includes('50 积分'));
  const userId = reg.json.user.id;

  // 2. Duplicate email returns 409
  const dup = await req('POST', '/api/auth/register', {
    email: 'learner@lirio.app',
    password: 'password123',
  });
  assert.equal(dup.status, 409);

  // 3. Wrong password returns 401; valid login returns token + profile
  const badLogin = await req('POST', '/api/auth/login', {
    email: 'learner@lirio.app',
    password: 'wrong-password',
  });
  assert.equal(badLogin.status, 401);

  const login = await req('POST', '/api/auth/login', {
    email: 'learner@lirio.app',
    password: 'password123',
  });
  assert.equal(login.status, 200);
  const token = login.json.token;
  assert.ok(token);

  // 4. Recharge pack_30 credits 330000 units, upgrades tier to 'pro', writes 'recharge' ledger entry
  const rech = await req('POST', '/api/billing/recharge', { packageId: 'pack_30' }, token);
  assert.equal(rech.status, 200);
  assert.equal(rech.json.user.tier, 'pro');
  assert.equal(rech.json.user.balanceUnits, 335000);
  assert.equal(rech.json.entry.kind, 'recharge');
  assert.equal(rech.json.entry.amountUnits, 330000);

  // 5. /api/ai/chat, /api/ai/tts, /api/ai/transcribe work without charging fees (costUnits = 0)
  const chat = await req(
    'POST',
    '/api/ai/chat',
    {
      feature: '口语陪练',
      messages: [
        { role: 'system', content: 'You are a helpful friend.' },
        { role: 'user', content: 'Hello, how is your day?' },
      ],
    },
    token,
  );
  assert.equal(chat.status, 200);
  assert.ok(chat.json.content.length > 0);
  assert.equal(chat.json.costUnits, 0);
  assert.equal(chat.json.balanceUnits, 335000);

  const tts = await req(
    'POST',
    '/api/ai/tts',
    { text: 'Good morning, welcome to IELTS speaking part one.', accent: 'uk', feature: '云端朗读' },
    token,
  );
  assert.equal(tts.status, 200);
  assert.ok(tts.json.audioBase64.length > 5);
  assert.equal(tts.json.costUnits, 0);
  assert.equal(tts.json.balanceUnits, 335000);

  const fakeWav = Buffer.alloc(1600, 1).toString('base64');
  const asr = await req(
    'POST',
    '/api/ai/transcribe',
    { wavBase64: fakeWav, durationSec: 5, feature: '云端识别' },
    token,
  );
  assert.equal(asr.status, 200);
  assert.ok(asr.json.text.length > 5);
  assert.equal(asr.json.costUnits, 0);

  // Verify ledger contains bonus + recharge (2)
  const ledgerRes = await req('GET', '/api/billing/ledger', null, token);
  assert.equal(ledgerRes.status, 200);
  assert.equal(ledgerRes.json.ledger.length, 2);

  // 6. When balance reaches 0, /api/ai/chat & /api/ai/tts STILL succeed (zero paywall)
  const balNow = ledgerRes.json.user.balanceUnits;
  deductUserBalance(db, {
    userId,
    costUnits: balNow,
    feature: 'drain_test',
    note: 'drain to zero',
  });
  const emptyChat = await req(
    'POST',
    '/api/ai/chat',
    { messages: [{ role: 'user', content: 'Hi' }] },
    token,
  );
  assert.equal(emptyChat.status, 200);
  assert.equal(emptyChat.json.costUnits, 0);

  const emptyTts = await req(
    'POST',
    '/api/ai/tts',
    { text: 'Hello world', accent: 'us' },
    token,
  );
  assert.equal(emptyTts.status, 200);
  assert.equal(emptyTts.json.costUnits, 0);

  // Confirm creditUserBalance still works after zero balance
  const refilled = creditUserBalance(db, {
    userId,
    amountUnits: 10000,
    feature: '恢复测试',
  });
  assert.equal(refilled.user.balanceUnits, 10000);

  // 7. Verify DeepSeek peak/off-peak + cache-hit pricing & TTS rate & demo ¥100 user
  const peakDay = new Date('2026-11-25T02:30:00Z'); // 10:30 Beijing Wed (Peak)
  const offPeakDay = new Date('2026-11-25T16:30:00Z'); // 00:30 Beijing Thu (Off-peak)
  const peakCost = calculateChatCostUnits('deepseek-chat', 1_000_000, 1_000_000, {
    cacheHitTokens: 500_000,
    cacheMissTokens: 500_000,
    now: peakDay,
  });
  const offPeakCost = calculateChatCostUnits('deepseek-chat', 1_000_000, 1_000_000, {
    cacheHitTokens: 500_000,
    cacheMissTokens: 500_000,
    now: offPeakDay,
  });
  // Peak (3x): 0.5*1200 + 0.5*60000 + 240000 = 270600 units (¥27.06); Off-peak is exact half = 135300 units (¥13.53)
  assert.equal(peakCost, 270600);
  assert.equal(offPeakCost, 135300);
  // TTS (3x upstream): 1000 UTF-8 bytes = ¥0.15 = 15 points = 1500 units, quantized up to 100 units (1 point)
  assert.equal(calculateTtsCostUnits(50), 100);
  assert.equal(calculateTtsCostUnits(100), 200);
  assert.equal(calculateTtsCostUnits(1000), 1500);

  const demo = seedDemoUser(db);
  assert.equal(demo.email, 'tester@lirio.app');
  assert.equal(demo.balanceUnits, 1_000_000);
  assert.equal(demo.tier, 'pro');

  // 8. Verify /admin dashboard (HTML + JSON negotiation) and /api/overview
  const dashHtml = await fetch(`${base}/admin`);
  assert.equal(dashHtml.status, 200);
  assert.ok((dashHtml.headers.get('content-type') || '').includes('text/html'));
  const htmlBody = await dashHtml.text();
  assert.ok(htmlBody.includes('Lirio 管理后台'));

  const dashJson = await fetch(`${base}/admin`, { headers: { Accept: 'application/json' } });
  assert.equal(dashJson.status, 200);
  const dashData = await dashJson.json();
  assert.equal(dashData.ok, true);

  const overviewRes = await req('GET', '/api/overview');
  assert.equal(overviewRes.status, 200);
  assert.ok(overviewRes.json.users.length >= 2);
  assert.ok(overviewRes.json.ledger.length >= 1);

  // 9. Verify auto-update feed endpoint (204 when empty/up-to-date, 200 when newer manifest exists)
  const noUpdate = await fetch(`${base}/api/updates/darwin/aarch64/0.5.2`);
  assert.equal(noUpdate.status, 204);

  const tmpRelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lirio-rel-'));
  process.env.LIRIO_RELEASES_DIR = tmpRelDir;
  try {
    fs.writeFileSync(
      path.join(tmpRelDir, 'latest.json'),
      JSON.stringify({
        version: '0.6.0',
        notes: 'Release notes',
        pub_date: '2026-11-26T00:00:00Z',
        platforms: {
          'darwin-aarch64': {
            url: `${base}/releases/Lirio-0.6.0-arm64.app.tar.gz`,
            signature: 'dummy-sig',
          },
        },
      }),
    );
    const hasUpdate = await fetch(`${base}/api/updates/darwin/aarch64/0.5.2`);
    assert.equal(hasUpdate.status, 200);
    const updJson = await hasUpdate.json();
    assert.equal(updJson.version, '0.6.0');
    assert.equal(updJson.signature, 'dummy-sig');

    const alreadyLatest = await fetch(`${base}/api/updates/darwin/aarch64/0.6.0`);
    assert.equal(alreadyLatest.status, 204);
  } finally {
    delete process.env.LIRIO_RELEASES_DIR;
    fs.rmSync(tmpRelDir, { recursive: true, force: true });
  }

  // 10. Verify 4-platform download website (/site/ and /site/versions.json)
  const siteHtml = await fetch(`${base}/site/`);
  assert.equal(siteHtml.status, 200);
  assert.ok((siteHtml.headers.get('content-type') || '').includes('text/html'));
  const siteText = await siteHtml.text();
  assert.ok(siteText.includes('Lirio'));

  const siteVer = await fetch(`${base}/site/versions.json`);
  assert.equal(siteVer.status, 200);
  const verJson = await siteVer.json();
  assert.ok(verJson.platforms.macos && verJson.platforms.windows && verJson.platforms.android && verJson.platforms.ios);

  // 11. Verify single-use redeem codes (admin generation + redemption + duplicate 409 + invalid 404)
  const genRes = await req('POST', '/api/admin/codes/generate', { presetId: 'pro_99', count: 2 });
  assert.equal(genRes.status, 201);
  assert.equal(genRes.json.codes.length, 2);
  const generatedCode = genRes.json.codes[0].code;
  assert.ok(generatedCode.startsWith('LIRIO-'));

  const listRes = await req('GET', '/api/admin/codes');
  assert.equal(listRes.status, 200);
  assert.ok(listRes.json.codes.some((c) => c.code === 'LIRIO-DEMO-9900-PRO1'));
  assert.ok(listRes.json.codes.some((c) => c.code === generatedCode));

  const badRedeem = await req('POST', '/api/billing/redeem', { code: 'LIRIO-NONE-0000-0000' }, token);
  assert.equal(badRedeem.status, 404);

  const beforeBal = refilled.user.balanceUnits;
  const goodRedeem = await req(
    'POST',
    '/api/billing/redeem',
    { code: `  ${generatedCode.toLowerCase()}  ` },
    token,
  );
  assert.equal(goodRedeem.status, 200);
  assert.equal(goodRedeem.json.user.balanceUnits, beforeBal + 100000);
  assert.equal(goodRedeem.json.user.tier, 'pro');
  assert.equal(goodRedeem.json.redeemCode.redeemedBy, userId);

  const dupRedeem = await req('POST', '/api/billing/redeem', { code: generatedCode }, token);
  assert.equal(dupRedeem.status, 409);

  // 12. Verify LIRIO_ADMIN_TOKEN protection for /admin dashboard HTML, overview API, admin codes, and login/logout cookie while / stays public
  const testAdminToken = 'lirio-super-admin-token-2026-test';
  process.env.LIRIO_ADMIN_TOKEN = testAdminToken;
  try {
    const unauthDash = await fetch(`${base}/admin`);
    assert.equal(unauthDash.status, 401);
    assert.ok((await unauthDash.text()).includes('LIRIO_ADMIN_TOKEN'));

    const unauthJson = await fetch(`${base}/admin`, { headers: { Accept: 'application/json' } });
    assert.equal(unauthJson.status, 401);

    const unauthOverview = await fetch(`${base}/api/overview`);
    assert.equal(unauthOverview.status, 401);

    const unauthCodes = await fetch(`${base}/api/admin/codes`);
    assert.equal(unauthCodes.status, 401);

    const unauthGen = await req('POST', '/api/admin/codes/generate', { presetId: 'topup_10', count: 1 });
    assert.equal(unauthGen.status, 401);

    // Public endpoints & root landing page stay reachable
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/styles.css`)).status, 200);
    assert.equal((await fetch(`${base}/app.js`)).status, 200);
    assert.equal((await fetch(`${base}/versions.json`)).status, 200);
    assert.equal((await fetch(`${base}/site/`)).status, 200);

    const badAdminLogin = await req('POST', '/api/admin/login', { token: 'wrong-token' });
    assert.equal(badAdminLogin.status, 401);

    const goodAdminLogin = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: testAdminToken }),
    });
    assert.equal(goodAdminLogin.status, 200);
    const setCookie = goodAdminLogin.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('lirio_admin=') && setCookie.includes('HttpOnly'));
    const cookieHeader = setCookie.split(';')[0];

    const authDash = await fetch(`${base}/admin`, { headers: { Cookie: cookieHeader } });
    assert.equal(authDash.status, 200);

    const authOverview = await fetch(`${base}/api/overview`, { headers: { Cookie: cookieHeader } });
    assert.equal(authOverview.status, 200);

    const headerOverview = await fetch(`${base}/api/overview`, {
      headers: { 'X-Admin-Token': testAdminToken },
    });
    assert.equal(headerOverview.status, 200);

    const adminLogout = await fetch(`${base}/api/admin/logout`, { method: 'POST' });
    assert.equal(adminLogout.status, 200);
    assert.ok((adminLogout.headers.get('set-cookie') || '').includes('Max-Age=0'));
  } finally {
    delete process.env.LIRIO_ADMIN_TOKEN;
  }

  // 13. Verify production guardrails + blocking unsigned /api/billing/recharge while keeping /api/billing/redeem working
  assert.throws(
    () => validateProductionConfig({ NODE_ENV: 'production' }),
    (err) =>
      err.message.includes('LIRIO_JWT_SECRET') &&
      err.message.includes('LIRIO_ADMIN_TOKEN') &&
      err.message.includes('LIRIO_LLM_API_KEY'),
  );
  assert.throws(
    () =>
      validateProductionConfig({
        NODE_ENV: 'production',
        LIRIO_JWT_SECRET: 'a'.repeat(32),
        LIRIO_ADMIN_TOKEN: 'b'.repeat(20),
        LIRIO_LLM_API_KEY: 'sk-real-prod-key-123456',
        LIRIO_SEED_DEMO: '1',
      }),
    (err) => err.message.includes('LIRIO_SEED_DEMO'),
  );
  const validProd = validateProductionConfig({
    NODE_ENV: 'production',
    LIRIO_JWT_SECRET: 'a'.repeat(32),
    LIRIO_ADMIN_TOKEN: 'b'.repeat(20),
    LIRIO_LLM_API_KEY: 'sk-real-prod-key-123456',
  });
  assert.equal(validProd.ok, true);
  assert.equal(validProd.mode, 'production');

  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  process.env.LIRIO_ADMIN_TOKEN = testAdminToken;
  try {
    const blockedRecharge = await req('POST', '/api/billing/recharge', { packageId: 'pack_10' }, token);
    assert.equal(blockedRecharge.status, 403);

    const prodGenRes = await fetch(`${base}/api/admin/codes/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': testAdminToken },
      body: JSON.stringify({ presetId: 'topup_10', count: 1 }),
    });
    assert.equal(prodGenRes.status, 201);
    const prodGenJson = await prodGenRes.json();
    const prodRedeem = await req('POST', '/api/billing/redeem', { code: prodGenJson.codes[0].code }, token);
    assert.equal(prodRedeem.status, 200);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    delete process.env.LIRIO_ADMIN_TOKEN;
  }

  // 14. Verify storefront config, order checkout, QR settings, sandbox & admin confirmation, lookup, TXT export, and redemption
  const storeCfg1 = await req('GET', '/api/store/config');
  assert.equal(storeCfg1.status, 200);
  assert.equal(storeCfg1.json.presets.length, 3);
  assert.equal(storeCfg1.json.sandboxPayEnabled, true);

  const saveSettingsRes = await req('POST', '/api/admin/settings', {
    wechatQr: 'data:image/png;base64,iVBORw0KGgo=',
    shopUrlPro99: 'https://shop.lirio.app/pro99',
    supportContact: '售后微信：lirio-help',
  });
  assert.equal(saveSettingsRes.status, 200);
  assert.equal(saveSettingsRes.json.settings.shopUrlPro99, 'https://shop.lirio.app/pro99');

  const storeCfg2 = await req('GET', '/api/store/config');
  assert.equal(storeCfg2.json.settings.wechatQr, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(storeCfg2.json.settings.supportContact, '售后微信：lirio-help');

  const unregisteredOrderRes = await req('POST', '/api/orders', {
    planId: 'pro_99',
    buyerEmail: 'unregistered_user_999',
    payChannel: 'wechat',
  });
  assert.equal(unregisteredOrderRes.status, 404);
  assert.ok(unregisteredOrderRes.json.error.includes('未注册'));

  const regBuyerRes = await req('POST', '/api/auth/register', {
    email: 'buyer@lirio.app',
    password: 'buyerPass123',
    name: 'Buyer',
  });
  assert.equal(regBuyerRes.status, 201);
  const buyerToken = regBuyerRes.json.token;

  const orderRes = await req('POST', '/api/orders', {
    planId: 'pro_99',
    buyerEmail: 'Buyer@Lirio.App',
    payChannel: 'wechat',
  });
  assert.equal(orderRes.status, 201);
  const ordNo = orderRes.json.order.orderNo;
  assert.ok(ordNo.startsWith('LR-'));
  assert.equal(orderRes.json.order.status, 'pending');

  const unauthGetOrder = await req('GET', `/api/orders/${ordNo}?email=buyer@lirio.app`);
  assert.equal(unauthGetOrder.status, 401);
  const wrongOwnerGet = await req('GET', `/api/orders/${ordNo}?email=other@lirio.app`, null, token);
  assert.equal(wrongOwnerGet.status, 403);
  const ownerGet = await req('GET', `/api/orders/${ordNo}?email=buyer@lirio.app`, null, buyerToken);
  assert.equal(ownerGet.status, 200);
  assert.equal(ownerGet.json.order.orderNo, ordNo);

  const confirmOrderRes = await req('POST', `/api/orders/${ordNo}/confirm`, {
    simulate: true,
    email: 'buyer@lirio.app',
  });
  assert.equal(confirmOrderRes.status, 200);
  assert.equal(confirmOrderRes.json.order.status, 'paid');
  const issuedCode = confirmOrderRes.json.order.issuedCode;
  assert.ok(issuedCode.startsWith('LIRIO-'));

  const idempotentConfirm = await req('POST', `/api/orders/${ordNo}/confirm`, {
    simulate: true,
    email: 'buyer@lirio.app',
  });
  assert.equal(idempotentConfirm.status, 200);
  assert.equal(idempotentConfirm.json.alreadyPaid, true);
  assert.equal(idempotentConfirm.json.order.issuedCode, issuedCode);

  const unauthLookupRes = await req('GET', '/api/orders/lookup?email=buyer@lirio.app');
  assert.equal(unauthLookupRes.status, 401);
  const wrongLookupRes = await req('GET', '/api/orders/lookup?email=buyer@lirio.app', null, token);
  assert.equal(wrongLookupRes.status, 403);
  const lookupRes = await req('GET', '/api/orders/lookup?email=buyer@lirio.app', null, buyerToken);
  assert.equal(lookupRes.status, 200);
  assert.ok(lookupRes.json.orders.some((o) => o.orderNo === ordNo && o.issuedCode === issuedCode));

  const meBeforeOrderRedeem = await req('GET', '/api/auth/me', null, token);
  const balBeforeOrderRedeem = meBeforeOrderRedeem.json.user.balanceUnits;
  const orderRedeemRes = await req('POST', '/api/billing/redeem', { code: issuedCode }, token);
  assert.equal(orderRedeemRes.status, 200);
  assert.equal(orderRedeemRes.json.user.balanceUnits, balBeforeOrderRedeem + 100000);

  const exportRes = await fetch(`${base}/api/admin/codes/export`);
  assert.equal(exportRes.status, 200);
  assert.ok((exportRes.headers.get('content-type') || '').includes('text/plain'));
  const exportTxt = await exportRes.text();
  assert.ok(exportTxt.includes('LIRIO-DEMO-9900-PRO1'));

  process.env.NODE_ENV = 'production';
  process.env.LIRIO_ADMIN_TOKEN = testAdminToken;
  try {
    const regProdBuyerRes = await req('POST', '/api/auth/register', {
      email: 'prod-buyer@lirio.app',
      password: 'prodBuyer123',
      name: 'ProdBuyer',
    });
    assert.equal(regProdBuyerRes.status, 201);

    const prodOrderRes = await req('POST', '/api/orders', {
      planId: 'topup_10',
      buyerEmail: 'prod-buyer@lirio.app',
      payChannel: 'alipay',
    });
    assert.equal(prodOrderRes.status, 201);
    const prodOrdNo = prodOrderRes.json.order.orderNo;

    const blockedSandboxConfirm = await req('POST', `/api/orders/${prodOrdNo}/confirm`, {
      simulate: true,
      email: 'prod-buyer@lirio.app',
    });
    assert.equal(blockedSandboxConfirm.status, 401);

    const adminConfirmRes = await fetch(`${base}/api/orders/${prodOrdNo}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': testAdminToken },
      body: '{}',
    });
    assert.equal(adminConfirmRes.status, 200);
    const adminConfirmJson = await adminConfirmRes.json();
    assert.equal(adminConfirmJson.order.status, 'paid');
    assert.ok(adminConfirmJson.order.issuedCode.startsWith('LIRIO-'));
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    delete process.env.LIRIO_ADMIN_TOKEN;
  }

  // 15. Verify account-bound Lifetime Pass entitlement, 3-day trial expiry, 3-device limit eviction, and device removal
  const devEmail = 'lifetime-guard@lirio.app';
  const devReg1 = await req('POST', '/api/auth/register', {
    email: devEmail,
    password: 'password123',
    name: 'Device Tester',
    deviceId: 'dev-1',
    deviceName: 'Mac Studio',
    platform: 'macos',
  });
  assert.equal(devReg1.status, 201);
  assert.equal(devReg1.json.entitlement.status, 'trial');
  assert.equal(devReg1.json.entitlement.hasAccess, true);
  assert.equal(devReg1.json.devices.length, 1);
  const dev1Token = devReg1.json.token;
  assert.equal((await req('GET', '/api/auth/me', null, dev1Token)).status, 200);
  await new Promise((r) => setTimeout(r, 5));

  const devLogin2 = await req('POST', '/api/auth/login', {
    email: devEmail,
    password: 'password123',
    deviceId: 'dev-2',
    deviceName: 'Windows PC',
    platform: 'windows',
  });
  assert.equal(devLogin2.status, 200);
  const dev2Token = devLogin2.json.token;
  await new Promise((r) => setTimeout(r, 5));

  const devLogin3 = await req('POST', '/api/auth/login', {
    email: devEmail,
    password: 'password123',
    deviceId: 'dev-3',
    deviceName: 'Android Phone',
    platform: 'android',
  });
  assert.equal(devLogin3.status, 200);
  assert.equal(devLogin3.json.devices.length, 3);
  await new Promise((r) => setTimeout(r, 5));

  // Logging in from dev-4 evicts the oldest inactive device (dev-1)
  const devLogin4 = await req('POST', '/api/auth/login', {
    email: devEmail,
    password: 'password123',
    deviceId: 'dev-4',
    deviceName: 'Spare Laptop',
    platform: 'macos',
  });
  assert.equal(devLogin4.status, 200);
  assert.equal(devLogin4.json.devices.length, 3);
  const dev4Token = devLogin4.json.token;

  const evictedCheck = await req('GET', '/api/auth/me', null, dev1Token);
  assert.equal(evictedCheck.status, 401);
  assert.equal(evictedCheck.json.code, 'DEVICE_REVOKED');
  assert.equal((await req('GET', '/api/auth/me', null, dev4Token)).status, 200);

  // Manual removal of dev-2 revokes dev-2 immediately
  const rmDev2 = await req('POST', '/api/auth/devices/remove', { deviceId: 'dev-2' }, dev4Token);
  assert.equal(rmDev2.status, 200);
  assert.equal((await req('GET', '/api/auth/me', null, dev2Token)).status, 401);

  // Backdate created_at by 5 days -> trial expires (hasAccess=false), then Lifetime Pass code restores lifetime access
  const fiveDaysAgo = Date.now() - 5 * 86400 * 1000;
  db.prepare('UPDATE users SET created_at = ? WHERE email = ?').run(fiveDaysAgo, devEmail);
  const expiredMe = await req('GET', '/api/auth/me', null, dev4Token);
  assert.equal(expiredMe.status, 200);
  assert.equal(expiredMe.json.entitlement.status, 'expired');
  assert.equal(expiredMe.json.entitlement.hasAccess, false);

  const genPassRes = await req('POST', '/api/admin/codes/generate', { presetId: 'pro_99', count: 1 });
  assert.equal(genPassRes.status, 201);
  const activateRes = await req(
    'POST',
    '/api/billing/redeem',
    { code: genPassRes.json.codes[0].code },
    dev4Token,
  );
  assert.equal(activateRes.status, 200);
  assert.equal(activateRes.json.entitlement.status, 'lifetime');
  assert.equal(activateRes.json.entitlement.hasAccess, true);
  assert.ok(activateRes.json.entitlement.offlineValidUntil > Date.now() + 10 * 86400 * 1000);
  assert.ok(activateRes.json.entitlement.signedProof);

  // 16. Verify Feedback & feature request submission, disallowed extension 400, text attachment upload, mock GitHub Issue sync, admin download & reply
  const badFbRes = await req(
    'POST',
    '/api/feedback',
    {
      category: 'listening',
      title: 'Upload audio file check',
      content: 'Should reject mp3 attachment upload',
      attachmentName: 'lesson.mp3',
      attachmentContent: 'binary',
    },
    token,
  );
  assert.equal(badFbRes.status, 400);

  process.env.LIRIO_MOCK_GITHUB = '1';
  let fbId = '';
  try {
    const fbRes = await req(
      'POST',
      '/api/feedback',
      {
        category: 'vocab',
        title: '新增生态专题词本',
        content: '希望能加入这些高频环保生态词汇供听写练习',
        attachmentName: 'ielts-custom.txt',
        attachmentContent: 'ecosystem\nbiodiversity\nsustainable\n',
        appVersion: '0.5.2',
      },
      token,
    );
    assert.equal(fbRes.status, 201);
    assert.equal(fbRes.json.githubSynced, true);
    assert.equal(fbRes.json.feedback.githubIssueNumber, 101);
    assert.equal(fbRes.json.feedback.attachmentName, 'ielts-custom.txt');
    fbId = fbRes.json.feedback.id;
  } finally {
    delete process.env.LIRIO_MOCK_GITHUB;
  }

  const mineRes = await req('GET', '/api/feedback/mine', null, token);
  assert.equal(mineRes.status, 200);
  assert.ok(mineRes.json.feedbacks.some((f) => f.id === fbId));

  const adminFbList = await req('GET', '/api/admin/feedbacks');
  assert.equal(adminFbList.status, 200);
  assert.ok(adminFbList.json.feedbacks.some((f) => f.id === fbId));

  const attRes = await fetch(`${base}/api/admin/feedbacks/${fbId}/attachment`);
  assert.equal(attRes.status, 200);
  assert.equal(await attRes.text(), 'ecosystem\nbiodiversity\nsustainable\n');

  const statusRes = await req('POST', `/api/admin/feedbacks/${fbId}/status`, {
    status: 'planned',
    adminReply: '已收录，预计下个版本上线！',
  });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.json.feedback.status, 'planned');
  assert.equal(statusRes.json.feedback.adminReply, '已收录，预计下个版本上线！');

  const mineUpdated = await req('GET', '/api/feedback/mine', null, token);
  const foundUpdated = mineUpdated.json.feedbacks.find((f) => f.id === fbId);
  assert.equal(foundUpdated.status, 'planned');
  assert.equal(foundUpdated.adminReply, '已收录，预计下个版本上线！');

  // 17. Verify Dictation AI proofreading mock & debit ledger
  const proofRes = await req(
    'POST',
    '/api/ai/chat',
    {
      feature: '字幕 AI 精校',
      temperature: 0.15,
      messages: [
        {
          role: 'system',
          content: 'You are an English listening transcript proofreader (字幕精校). Return {"items":[{"i":1,"t":"...","zh":"..."}]}.',
        },
        {
          role: 'user',
          content: 'Lines:\n[{"i":1,"t":"dr brown went to the station"},{"i":2,"t":"it was raining heavily"}]',
        },
      ],
    },
    token,
  );
  assert.equal(proofRes.status, 200);
  const proofParsed = JSON.parse(proofRes.json.content);
  assert.equal(proofParsed.items.length, 2);
  assert.equal(proofParsed.items[0].i, 1);
  assert.ok(proofParsed.items[0].t.startsWith('Dr brown'));
  assert.ok(proofParsed.items[0].zh.includes('（测试译文）'));
  assert.equal(proofRes.json.costUnits, 0);

  // 17b. Verify Cloud Sync round-trip (/api/sync/state) & Community QQ config (/api/community/config)
  const emptySync = await req('GET', '/api/sync/state', null, token);
  assert.equal(emptySync.status, 200);
  assert.equal(emptySync.json.snapshot, null);

  const sampleSyncPayload = JSON.stringify({
    app: 'Lirio',
    version: 1,
    entries: { 'aboboo-corpus-state-v1': { activeBookId: 'ielts_807', stats: {} } },
  });
  const putSync = await req(
    'PUT',
    '/api/sync/state',
    { payload: sampleSyncPayload, deviceName: 'MacBook Pro' },
    token,
  );
  assert.equal(putSync.status, 200);
  assert.ok(putSync.json.snapshot.byteSize > 20);
  assert.equal(putSync.json.snapshot.deviceName, 'MacBook Pro');

  const getSync = await req('GET', '/api/sync/state', null, token);
  assert.equal(getSync.status, 200);
  assert.equal(getSync.json.snapshot.payload, sampleSyncPayload);

  const saveComm = await req('POST', '/api/admin/settings', {
    qqGroupNumber: '987654321',
    qqGroupName: 'Lirio 英语学习群',
    qqGroupQr: 'data:image/png;base64,iVBORw0KGgo=',
    communityNote: '欢迎加入交流英语与产品建议',
  });
  assert.equal(saveComm.status, 200);

  const commCfg = await req('GET', '/api/community/config');
  assert.equal(commCfg.status, 200);
  assert.equal(commCfg.json.community.qqGroupNumber, '987654321');
  assert.equal(commCfg.json.community.qqGroupName, 'Lirio 英语学习群');
  assert.equal(commCfg.json.community.qqGroupQr, 'data:image/png;base64,iVBORw0KGgo=');

  // 18. Verify plain unique username auth (without @), length/char rules, and order checkout/lookup
  assert.equal((await req('POST', '/api/auth/register', { email: 'ab', password: 'password123' })).status, 400);
  assert.equal((await req('POST', '/api/auth/register', { email: 'bad user!', password: 'password123' })).status, 400);
  assert.equal((await req('POST', '/api/auth/register', { email: 'cherry_01', password: 'pass word' })).status, 400);
  assert.equal(
    (await req('POST', '/api/auth/register', { email: 'cherry_01', password: 'a'.repeat(33) })).status,
    400,
  );

  const userReg = await req('POST', '/api/auth/register', {
    email: 'cherry_01',
    password: 'password123',
    name: '',
  });
  assert.equal(userReg.status, 201);
  assert.equal(userReg.json.user.email, 'cherry_01');
  assert.equal(userReg.json.user.name, 'cherry_01');

  const userDup = await req('POST', '/api/auth/register', {
    email: 'Cherry_01',
    password: 'password123',
  });
  assert.equal(userDup.status, 409);

  const userLogin = await req('POST', '/api/auth/login', {
    email: 'cherry_01',
    password: 'password123',
  });
  assert.equal(userLogin.status, 200);
  const cherryToken = userLogin.json.token;

  const acctOrder = await req('POST', '/api/orders', { planId: 'pro_99', buyerEmail: 'cherry_01' });
  assert.equal(acctOrder.status, 201);
  const acctLookup = await req('GET', '/api/orders/lookup?email=cherry_01', null, cherryToken);
  assert.equal(acctLookup.status, 200);
  assert.ok(acctLookup.json.orders.some((o) => o.orderNo === acctOrder.json.order.orderNo));

  // 19. Security Guardrails: sync secret stripping, AI input bounds, rate limits, and CORS allowlist
  const dirtySyncPayload = JSON.stringify({
    app: 'Lirio',
    version: 1,
    entries: {
      'aboboo-speak-state-v2': {
        config: {
          textApiKey: 'sk-secret-should-be-stripped-1234',
          speechApiKey: 'sk-speech-should-be-stripped-5678',
          providers: {
            deepseek: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-prov-should-be-stripped-9999', model: 'deepseek-chat' },
          },
        },
        sessions: [],
      },
      'lirio-account-v1': { token: 'jwt-should-be-nullified' },
    },
  });
  const dirtyPut = await req('PUT', '/api/sync/state', { payload: dirtySyncPayload }, cherryToken);
  assert.equal(dirtyPut.status, 200);
  const cleanGet = await req('GET', '/api/sync/state', null, cherryToken);
  assert.equal(cleanGet.status, 200);
  assert.ok(!cleanGet.json.snapshot.payload.includes('sk-secret-should-be-stripped'));
  assert.ok(!cleanGet.json.snapshot.payload.includes('sk-speech-should-be-stripped'));
  assert.ok(!cleanGet.json.snapshot.payload.includes('sk-prov-should-be-stripped'));
  assert.ok(!cleanGet.json.snapshot.payload.includes('jwt-should-be-nullified'));

  const tooManyMsgs = Array.from({ length: 33 }, (_, i) => ({ role: 'user', content: `msg ${i}` }));
  assert.equal((await req('POST', '/api/ai/chat', { messages: tooManyMsgs }, cherryToken)).status, 400);
  assert.equal(
    (await req('POST', '/api/ai/chat', { messages: [{ role: 'tool', content: 'hi' }] }, cherryToken)).status,
    400,
  );
  assert.equal(
    (await req('POST', '/api/ai/chat', { messages: [{ role: 'user', content: 'a'.repeat(48001) }] }, cherryToken))
      .status,
    400,
  );
  assert.equal(
    (await req('POST', '/api/ai/tts', { text: 'b'.repeat(1201), accent: 'uk' }, cherryToken)).status,
    400,
  );

  const prevChatRpm = process.env.LIRIO_BETA_CHAT_RPM;
  process.env.LIRIO_BETA_CHAT_RPM = '2';
  try {
    assert.equal(
      (await req('POST', '/api/ai/chat', { messages: [{ role: 'user', content: '1' }] }, buyerToken)).status,
      200,
    );
    assert.equal(
      (await req('POST', '/api/ai/chat', { messages: [{ role: 'user', content: '2' }] }, buyerToken)).status,
      200,
    );
    const rateLimitedChat = await req(
      'POST',
      '/api/ai/chat',
      { messages: [{ role: 'user', content: '3' }] },
      buyerToken,
    );
    assert.equal(rateLimitedChat.status, 429);
  } finally {
    if (prevChatRpm === undefined) delete process.env.LIRIO_BETA_CHAT_RPM;
    else process.env.LIRIO_BETA_CHAT_RPM = prevChatRpm;
  }

  const evilCors = await fetch(`${base}/api/health`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(evilCors.headers.get('access-control-allow-origin'), null);
  const appCors = await fetch(`${base}/api/health`, { headers: { Origin: 'tauri://localhost' } });
  assert.equal(appCors.headers.get('access-control-allow-origin'), 'tauri://localhost');
  const siteCors = await fetch(`${base}/api/health`, { headers: { Origin: 'https://lirio.deltae.tech' } });
  assert.equal(siteCors.headers.get('access-control-allow-origin'), 'https://lirio.deltae.tech');

  // 20. Verify streaming SSE chat endpoint (/api/ai/chat/stream)
  const streamRes = await fetch(`${base}/api/ai/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${cherryToken}`,
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Say hello warmly.' }],
    }),
  });
  assert.equal(streamRes.status, 200);
  assert.ok((streamRes.headers.get('content-type') || '').includes('text/event-stream'));
  assert.equal(streamRes.headers.get('access-control-allow-origin'), 'tauri://localhost');
  const sseBody = await streamRes.text();
  assert.ok(sseBody.includes('"delta":'));
  assert.ok(sseBody.includes('"done":true'));

  const badStream = await req('POST', '/api/ai/chat/stream', { messages: [{ role: 'tool', content: 'x' }] }, cherryToken);
  assert.equal(badStream.status, 400);

  // 21. Verify streaming ASR token endpoint (Soniox, Tencent, and monthly hard quota cap)
  const unauthAsrToken = await req('POST', '/api/ai/asr-stream-token', {});
  assert.equal(unauthAsrToken.status, 401);
  const asrTokenRes = await req('POST', '/api/ai/asr-stream-token', {}, cherryToken);
  assert.equal(asrTokenRes.status, 200);
  assert.equal(asrTokenRes.json.ok, true);
  assert.equal(asrTokenRes.json.provider, 'soniox');
  assert.ok(String(asrTokenRes.json.apiKey || '').startsWith('temp:'));
  assert.equal(asrTokenRes.json.wsUrl, 'wss://stt-rt.soniox.com/transcribe-websocket');
  assert.equal(asrTokenRes.json.model, 'stt-rt-v6');
  assert.ok(asrTokenRes.json.expiresAt > Date.now());
  assert.equal(asrTokenRes.json.quota.used, 1);

  const prevProvider = process.env.LIRIO_STREAM_ASR_PROVIDER;
  const prevMonthlyMax = process.env.LIRIO_ASR_STREAM_MONTHLY_MAX_SESSIONS;
  try {
    process.env.LIRIO_STREAM_ASR_PROVIDER = 'tencent';
    process.env.LIRIO_ASR_STREAM_MONTHLY_MAX_SESSIONS = '2';
    const tcRes = await req('POST', '/api/ai/asr-stream-token', {}, cherryToken);
    assert.equal(tcRes.status, 200);
    assert.equal(tcRes.json.provider, 'tencent');
    assert.ok(String(tcRes.json.wsUrl || '').startsWith('wss://asr.cloud.tencent.com/asr/v2/'));
    assert.equal(tcRes.json.singleUse, true);
    assert.equal(tcRes.json.quota.used, 2);
    assert.equal(tcRes.json.quota.limit, 2);

    const quotaBlocked = await req('POST', '/api/ai/asr-stream-token', {}, cherryToken);
    assert.equal(quotaBlocked.status, 503);
    assert.equal(quotaBlocked.json.quotaReached, true);
    assert.equal(quotaBlocked.json.used, 2);
    assert.equal(quotaBlocked.json.limit, 2);
  } finally {
    if (prevProvider === undefined) delete process.env.LIRIO_STREAM_ASR_PROVIDER;
    else process.env.LIRIO_STREAM_ASR_PROVIDER = prevProvider;
    if (prevMonthlyMax === undefined) delete process.env.LIRIO_ASR_STREAM_MONTHLY_MAX_SESSIONS;
    else process.env.LIRIO_ASR_STREAM_MONTHLY_MAX_SESSIONS = prevMonthlyMax;
  }

  // 22. Verify Tencent SOE signed WebSocket token endpoint & monthly hard quota cap
  assert.equal((await req('POST', '/api/ai/soe-token', {})).status, 401);
  const prevSoeMax = process.env.LIRIO_SOE_MONTHLY_MAX_SESSIONS;
  try {
    process.env.LIRIO_SOE_MONTHLY_MAX_SESSIONS = '2';
    const soeSentence = await req('POST', '/api/ai/soe-token', { referenceText: 'I love coffee.' }, cherryToken);
    assert.equal(soeSentence.status, 200);
    assert.equal(soeSentence.json.ok, true);
    assert.equal(soeSentence.json.provider, 'tencent_soe');
    assert.equal(soeSentence.json.wantsIpa, true);
    assert.equal(soeSentence.json.evalMode, 1);
    assert.ok(String(soeSentence.json.wsUrl || '').startsWith('wss://soe.cloud.tencent.com/soe/api/'));
    assert.equal(soeSentence.json.quota.used, 1);

    const soeFree = await req('POST', '/api/ai/soe-token', { referenceText: '包含中文切换自由说' }, cherryToken);
    assert.equal(soeFree.status, 200);
    assert.equal(soeFree.json.wantsIpa, false);
    assert.equal(soeFree.json.evalMode, 4);
    assert.equal(soeFree.json.quota.used, 2);

    const soeBlocked = await req('POST', '/api/ai/soe-token', {}, cherryToken);
    assert.equal(soeBlocked.status, 503);
    assert.equal(soeBlocked.json.quotaReached, true);
    assert.equal(soeBlocked.json.used, 2);
    assert.equal(soeBlocked.json.limit, 2);
  } finally {
    if (prevSoeMax === undefined) delete process.env.LIRIO_SOE_MONTHLY_MAX_SESSIONS;
    else process.env.LIRIO_SOE_MONTHLY_MAX_SESSIONS = prevSoeMax;
  }

  console.log('ALL LIRIO PRO SERVER TESTS PASSED (22/22)');
} finally {
  server.close();
}
