import test from 'node:test';
import assert from 'node:assert/strict';
import {TTSBackend} from '../core/backend.js';
import {Providers, buildRequest, httpError, audioBlob} from '../core/providers.js';
import {TTSParameters as P, breezeAddressError, roleSpeechSpeed} from '../core/parameters.js';
import {buildBreezeRequest, breezeRoute, breezeInstruction, breezeVoiceInfo, BREEZE_TAGS_ZH} from '../core/breeze.js';
import {BREEZE_API, BREEZE_PROXY_URL, BREEZE_KEYS_PAGE, BREEZE_USAGE_PAGE, BREEZE_PRICING_PAGE, BREEZE_OFFICIAL_LABEL, breezeOfficial} from '../core/breeze.js';
import {noTavernProxy} from '../core/proxy-url.js';
import {freshState, normalizeSettings, validateSettings, modelRules} from '../core/state.js';
import {parseVoiceModels, mergeVoiceModels, voiceModelId} from '../core/model-catalog.js';
import {validateKey, MULTI_KEY, KEY_ENGINES} from '../core/keys.js';
import {normalizePool} from '../core/auto-voice.js';
import {findRoute} from '../core/routes.js';
import {engines} from '../ui/common.js';
import {FLOAT_GLOW} from '../core/floating.js';
import {PROMPT_BLOCKS} from '../core/prompt-rule-defaults.js';
import {promptText} from '../core/prompt-rules.js';
import {readFileSync} from 'node:fs';

const connection = (params = {}) => ({model: 'breeze-tts-2', params: {...P.defaults('breeze'), ...params}});
const role = {voice: 'voc_abc123', model: 'breeze-tts-2'};
const json = (data, status = 200) => new Response(JSON.stringify(data), {status, headers: {'content-type': 'application/json'}});
const sound = () => new Response(new Uint8Array([0xff, 0xfb, 0x90, 1, 2, 3]), {status: 200, headers: {'content-type': 'audio/mpeg'}});
const refused = (code, status) => json({ok: false, code, detail: 'Refused.', error: 'Refused.'}, status);
// A providers whose every call goes through the tavern's proxy, answered by `serve`.
const throughTavern = serve => {
  const providers = new Providers();
  providers.setKey('breeze', 'brz_one');
  providers.proxy = serve;
  return providers;
};

test('Breeze Blue is one of the engines, with a card, a key store and a connection of its own', () => {
  assert.equal(engines.breeze, 'Breeze Blue');
  assert.ok(KEY_ENGINES.includes('breeze') && MULTI_KEY.has('breeze'));
  assert.equal(validateKey('breeze', 'brz_aaa, brz_bbb\nc brz_ccc'), 'brz_aaa\nbrz_bbb\nc\nbrz_ccc');
  const state = freshState(), breeze = state.connections.breeze;
  assert.equal(breeze.model, 'breeze-tts-2');
  assert.equal(breeze.params.url, '/proxy/https://api.breeze.blue');
  assert.equal(breeze.params.output_format, 'mp3_24000_128');
  assert.equal(breeze.params.speed, 1);
  assert.equal(breeze.params.language_code, 'auto');
  assert.equal(P.validate('breeze', breeze), '');
  assert.deepEqual(P.catalogs.breeze.groups.map(g => g.id), ['connection', 'common', 'audio', 'style', 'language', 'voices']);
  // The platform's own pages are built in, so nobody has to go looking for them.
  assert.equal(BREEZE_API, 'https://api.breeze.blue');
  assert.equal(BREEZE_KEYS_PAGE, 'https://breezeblue.ai/app/developer/api-keys');
  assert.equal(BREEZE_USAGE_PAGE, 'https://breezeblue.ai/app/developer/usage');
  assert.equal(BREEZE_PRICING_PAGE, 'https://breezeblue.ai/pricing');
});

test('a line is Breeze\'s own request: the voice in the path, the emotion as an instruction, only what differs from the defaults', () => {
  const line = {text: '你还好吗？[叹气]', emotion: '委屈'};
  const request = buildRequest('breeze', connection(), role, line);
  assert.equal(request.url, 'https://api.breeze.blue/v1/text-to-speech/voc_abc123?output_format=mp3_24000_128');
  assert.equal(request.viaTavern, true);
  assert.deepEqual(request.body, {text: '你还好吗？[叹气]', instructions: '用委屈的语气说', model_id: 'breeze-tts-2'});
  assert.equal(request.engine, 'breeze');
  assert.equal(request.format, 'mp3_24000_128');
  assert.equal(request.sampleRate, 24000);
  assert.equal(request.channels, 1);
  assert.equal(request.voice, undefined, 'the voice is in the address, not a field of its own');
  // The emotion is never written into the text, as it is for engines that read tags in the line itself.
  assert.equal(P.emotionTag('breeze', 'breeze-tts-2', '委屈', line.text), line.text);

  // Settings at their defaults are left out; those the user changed are sent.
  const tuned = buildRequest('breeze', connection({speed: 1.2, volume: 0.8, guidance_scale: 2.5, use_speaker_boost: 'off', context: '温柔，语速稍慢', language_code: 'zh'}), role, {text: '嗯。', emotion: ''});
  assert.deepEqual(tuned.body, {
    text: '嗯。',
    voice_settings: {speed: 1.2, volume: 0.8, guidance_scale: 2.5, use_speaker_boost: false},
    instructions: '温柔，语速稍慢',
    model_id: 'breeze-tts-2',
    language_code: 'zh',
  });
  assert.equal(buildRequest('breeze', connection({output_format: 'wav_24000'}), role, line).format, 'wav_24000');

  // A voice id is sent as one path segment, whatever it holds.
  assert.match(buildRequest('breeze', connection(), {voice: 'a/b?c'}, line).url, /\/text-to-speech\/a%2Fb%3Fc\?output_format=/);
  assert.throws(() => buildRequest('breeze', connection(), {voice: '  '}, line), /请先选择 Breeze Blue 音色/);
});

test('a word of emotion becomes an instruction; a sentence already saying how is sent as written', () => {
  assert.equal(breezeInstruction('委屈'), '用委屈的语气说');
  assert.equal(breezeInstruction('开心。'), '用开心的语气说');
  assert.equal(breezeInstruction(''), '');
  assert.equal(breezeInstruction('用颤抖沙哑、带着哭腔，夹杂着质问的语气说'), '用颤抖沙哑、带着哭腔，夹杂着质问的语气说');
  assert.equal(breezeInstruction('低声说'), '低声说');
  const both = buildRequest('breeze', connection({context: '温柔'}), role, {text: '好。', emotion: '开心'});
  assert.equal(both.body.instructions, '温柔；用开心的语气说');
});

test('the address decides where a request goes: the tavern\'s proxy by default, a relay of one\'s own directly', () => {
  assert.deepEqual(breezeRoute(connection()), {url: 'https://api.breeze.blue', viaTavern: true});
  assert.deepEqual(breezeRoute(connection({url: ''})), {url: 'https://api.breeze.blue', viaTavern: true});
  assert.deepEqual(breezeRoute(connection({url: '/proxy/https://tts.example.com/v1/'})), {url: 'https://tts.example.com', viaTavern: true});
  assert.deepEqual(breezeRoute(connection({url: 'https://tts.example.workers.dev/'})), {url: 'https://tts.example.workers.dev', viaTavern: false});
  // Breeze's own address, written as it is: no web page can ask it, so the request is not sent through the proxy on its behalf.
  assert.deepEqual(breezeRoute(connection({url: 'https://api.breeze.blue'})), {url: 'https://api.breeze.blue', viaTavern: false});
  assert.deepEqual(breezeRoute(connection({url: 'not an address'})), {url: '', viaTavern: false});
  assert.deepEqual(breezeRoute(connection({url: '/proxy/ftp://example.com'})), {url: '', viaTavern: false});
  // A relay's address is a base: Breeze's own version path at its end is not repeated, and a query string makes it invalid.
  assert.deepEqual(breezeRoute(connection({url: 'https://tts.example.workers.dev/v1'})), {url: 'https://tts.example.workers.dev', viaTavern: false});
  assert.deepEqual(breezeRoute(connection({url: 'https://tts.example.com/base/v1/'})), {url: 'https://tts.example.com/base', viaTavern: false});
  assert.deepEqual(breezeRoute(connection({url: 'https://tts.example.com/?x=1'})), {url: '', viaTavern: false});
  assert.deepEqual(breezeRoute(connection({url: '/proxy/https://user:pw@tts.example.com'})), {url: '', viaTavern: false});
  // The built-in official address: as saved at first, or left empty. Anything else is a relay of one's own.
  assert.equal(breezeOfficial(connection()), true);
  assert.equal(breezeOfficial(connection({url: ''})), true);
  assert.equal(breezeOfficial(connection({url: '/proxy/https://tts.example.com'})), false);
  assert.equal(breezeOfficial(connection({url: 'https://tts.example.workers.dev'})), false);
  assert.equal(BREEZE_PROXY_URL, '/proxy/' + BREEZE_API);
  assert.match(BREEZE_OFFICIAL_LABEL, /api\.breeze\.blue/);
  // An address no request can go to is refused when a line is asked for, in words.
  assert.throws(() => buildRequest('breeze', connection({url: 'not an address'}), role, {text: '好。'}), /接口地址/);
  assert.throws(() => buildRequest('breeze', connection({url: '/proxy/ftp://example.com'}), role, {text: '好。'}), /接口地址/);

  const relay = buildRequest('breeze', connection({url: 'https://tts.example.workers.dev'}), role, {text: '好。'});
  assert.equal(relay.viaTavern, undefined);
  assert.equal(relay.url, 'https://tts.example.workers.dev/v1/text-to-speech/voc_abc123?output_format=mp3_24000_128');
});

test('a wrong address is refused when it is saved, and never when settings are loaded', () => {
  const state = normalizeSettings(freshState());
  assert.equal(breezeAddressError(state.connections.breeze), '');
  const bad = structuredClone(state); bad.connections.breeze.params.url = 'not an address';
  assert.match(breezeAddressError(bad.connections.breeze), /接口地址格式不对/);
  const official = structuredClone(state); official.connections.breeze.params.url = 'https://api.breeze.blue/';
  assert.match(breezeAddressError(official.connections.breeze), /官方接口已经内置/);
  assert.match(breezeAddressError(official.connections.breeze), /直接填 api\.breeze\.blue 是不行的/);
  const relayed = structuredClone(state); relayed.connections.breeze.params.url = 'https://tts.example.workers.dev/v1/';
  assert.equal(breezeAddressError(relayed.connections.breeze), '');
  // Loading settings is never stopped by it: a saved mistake must not keep the plugin from opening.
  assert.equal(P.validate('breeze', bad.connections.breeze), '');
  assert.doesNotThrow(() => validateSettings(bad));
  assert.doesNotThrow(() => validateSettings(official));
});

test('saving the connection refuses an address no request can go to, before anything is written', () => {
  const written = [];
  const backend = Object.assign(Object.create(TTSBackend.prototype), {
    settings: normalizeSettings(freshState()),
    getState() { return structuredClone(this.settings); },
    save(next) { validateSettings(next); written.push(next); this.settings = next; return next; },
  });
  backend.saveConnection('breeze', {params: {url: 'https://tts.example.workers.dev', speed: 1.1}});
  assert.equal(written.length, 1);
  assert.equal(backend.settings.connections.breeze.params.url, 'https://tts.example.workers.dev');
  assert.equal(backend.settings.connections.breeze.params.speed, 1.1);
  assert.throws(() => backend.saveConnection('breeze', {params: {url: 'https://api.breeze.blue'}}), /直接填 api\.breeze\.blue 是不行的/);
  assert.throws(() => backend.saveConnection('breeze', {params: {url: '/proxy/ftp://x'}}), /接口地址格式不对/);
  assert.equal(written.length, 1, 'nothing is written for a refused address');
  assert.equal(backend.settings.connections.breeze.params.url, 'https://tts.example.workers.dev');
  // The other engines keep their own rules: an address is theirs to check.
  backend.saveConnection('doubao', {params: {context: '温柔'}});
  assert.equal(written.length, 2);
});

test('settings with a role on Breeze Blue load, and values out of range are refused', () => {
  const state = freshState();
  state.routes.push({id: 'r1', name: '诺亚', engine: 'breeze', voice: 'voc_abc', model: 'breeze-tts-2'});
  assert.doesNotThrow(() => validateSettings(normalizeSettings(state)));
  const out = normalizeSettings(state); out.connections.breeze.params.speed = 9;
  assert.match(P.validate('breeze', out.connections.breeze), /语速/);
  const loud = normalizeSettings(state); loud.connections.breeze.params.volume = 0;
  assert.match(P.validate('breeze', loud.connections.breeze), /音量/);
  const guide = normalizeSettings(state); guide.connections.breeze.params.guidance_scale = 0.5;
  assert.match(P.validate('breeze', guide.connections.breeze), /指令强度/);
  assert.equal(voiceModelId('breeze', 'breeze-tts-2'), true);
  assert.equal(voiceModelId('breeze', 'bad id'), false);
  assert.equal(findRoute(state.routes, '诺亚').engine, 'breeze');
});

test('the key goes as xi-api-key, never as Authorization, and the sound is the answer', async () => {
  const seen = [];
  const providers = throughTavern(async (url, init) => { seen.push([url, init]); return sound(); });
  const blob = await providers.synthesize(buildRequest('breeze', connection(), role, {text: '你好。'}));
  assert.equal(blob.type, 'audio/mpeg');
  assert.equal(blob.size, 6);
  assert.equal(seen.length, 1);
  assert.equal(seen[0][1].headers['xi-api-key'], 'brz_one');
  assert.equal(seen[0][1].headers.Authorization, undefined);
  assert.equal(seen[0][1].method, 'POST');
  assert.equal(seen[0][1].credentials, undefined, 'the tavern\'s own login is left to the tavern');
});

test('a refused key gives way to the next one; a used-up account is said in Breeze\'s own words', async () => {
  const seen = [];
  const providers = new Providers();
  providers.setKey('breeze', 'brz_dead\nbrz_live');
  const keys = providers.keyList('breeze');
  assert.equal(keys.length, 2);
  providers.proxy = async (url, init) => {
    seen.push(init.headers['xi-api-key']);
    // The key in use first is refused; whichever is next is accepted.
    return seen.length === 1 ? refused('AUTH_INVALID_SESSION', 401) : sound();
  };
  const blob = await providers.synthesize(buildRequest('breeze', connection(), role, {text: '你好。'}));
  assert.equal(blob.size, 6);
  // Both requests went with saved keys, the first with the one in use and the second with the other one.
  const savedKeys = providers.pool('breeze').keys;
  assert.equal(savedKeys.length, 2);
  assert.ok(savedKeys.includes(seen[0]) && savedKeys.includes(seen[1]));
  assert.notEqual(seen[0], seen[1], 'the second request goes with another key');
  assert.equal(seen[1], providers.currentKey('breeze'), 'the key that worked is the one in use from now on');
  assert.equal(providers.keyPool('breeze').refused, 1, 'the refused key is not tried again while the page is open');

  // Every key out of credit: one error, in the service's words, with no key in it.
  const spent = throughTavern(async () => refused('BILLING_INSUFFICIENT_CREDITS', 402));
  spent.setKey('breeze', 'brz_aaa\nbrz_bbb');
  await assert.rejects(spent.synthesize(buildRequest('breeze', connection(), role, {text: '你好。'})), error => {
    assert.equal(error.status, 402);
    assert.match(error.message, /点数用完了/);
    assert.match(error.message, /2 个密钥都试过了/);
    for (const key of providers.pool('breeze').keys) assert.ok(!error.message.includes(key), 'no key is shown');
    return true;
  });
});

test('what a refusal means, from its code', async () => {
  const said = async (code, status) => (await httpError('breeze', refused(code, status), '', ['brz_one'])).message;
  // The service answers this for a wrong key too (seen with a real call), so the words cover both.
  assert.match(await said('AUTH_REQUIRED', 401), /密钥不对，或者没有带上密钥/);
  assert.match(await said('API_KEY_CREDIT_LIMIT_EXCEEDED', 402), /密钥的点数预算用完了/);
  assert.match(await said('RESOURCE_NOT_FOUND', 404), /找不到这个音色或模型/);
  assert.match(await said('VALIDATION_ERROR', 422), /最多 1000 字/);
  assert.match(await said('GENERATION_CONCURRENCY_EXCEEDED', 429), /同时生成的太多了/);
  // A code of its own that is not known here: the service's words, and the status.
  const unknown = await httpError('breeze', refused('SOMETHING_NEW', 418), '', ['brz_one']);
  assert.match(unknown.message, /HTTP 418 · 请求失败（SOMETHING_NEW：Refused\.）/);
  assert.equal(unknown.code, 'SOMETHING_NEW');
  // A refusal that is not JSON: said as it is.
  assert.match((await httpError('breeze', new Response('gateway timeout', {status: 504}), '', [])).message, /HTTP 504/);
});

test('a tavern without the proxy, or with it switched off, is said in so many words', async () => {
  const read = serve => throughTavern(serve).synthesize(buildRequest('breeze', connection(), role, {text: '你好。'}));
  await assert.rejects(read(async () => new Response('CORS proxy is disabled', {status: 403, headers: {'content-type': 'text/html'}})), /enableCorsProxy/);
  await assert.rejects(read(async () => new Response('<!DOCTYPE html><html><head><title>SillyTavern</title></head><body></body></html>', {status: 200, headers: {'content-type': 'text/html'}})), /酒馆的转发返回的是网页/);
  await assert.rejects(read(async () => new Response('{"detail":"x"}', {status: 500, headers: {'content-type': 'text/html'}})), error => !/BREEZE/.test(error.message));
  const none = new Providers();
  none.setKey('breeze', 'brz_one');
  await assert.rejects(none.synthesize(buildRequest('breeze', connection(), role, {text: '你好。'})), /enableCorsProxy/);
  // The tavern itself cannot be reached.
  await assert.rejects(read(async () => { throw Error('offline'); }), /连不上酒馆的转发/);
  // A tavern behind a login whose session ran out.
  await assert.rejects(read(async () => new Response('<html><title>Login</title></html>', {status: 401, headers: {'content-type': 'text/html'}})), /登录页面/);
  // A relay that cannot be reached is said to be one.
  const direct = new Providers(async () => { throw Error('无法连接语音服务，请检查网络或浏览器跨域限制'); });
  direct.setKey('breeze', 'brz_one');
  await assert.rejects(direct.synthesize(buildRequest('breeze', connection({url: 'https://tts.example.workers.dev'}), role, {text: '你好。'})), /连不上「接口地址」里的中转/);
});

test('the same in every tavern: a line goes through /proxy/ whatever the host is, and a tavern is judged by its answer', async () => {
  // Current TauriTavern (2.5.1 and later) has a /proxy/ of its own, with no switch to turn on, so the built-in
  // address works there as it is. Where the plugin runs changes nothing about how a line is asked for.
  const seen = [];
  const providers = throughTavern(async (url, init) => { seen.push([url, init.headers['xi-api-key']]); return sound(); });
  const line = {text: '你好。'};
  globalThis.__TAURITAVERN__ = {};
  try {
    assert.equal(buildRequest('breeze', connection(), role, line).viaTavern, true);
    assert.equal((await providers.synthesize(buildRequest('breeze', connection(), role, line))).size, 6);
  } finally { delete globalThis.__TAURITAVERN__; }
  assert.equal((await providers.synthesize(buildRequest('breeze', connection(), role, line))).size, 6);
  assert.deepEqual(seen, [
    ['https://api.breeze.blue/v1/text-to-speech/voc_abc123?output_format=mp3_24000_128', 'brz_one'],
    ['https://api.breeze.blue/v1/text-to-speech/voc_abc123?output_format=mp3_24000_128', 'brz_one'],
  ], 'the same request, the same way, in TauriTavern and out of it');

  // Whether a tavern forwards is read from what comes back, never from its name.
  const ownPage = '<!DOCTYPE html><html><head><title>TauriTavern</title></head><body></body></html>';
  assert.equal(noTavernProxy(ownPage), true, 'a page of its own: it did not forward');
  assert.equal(noTavernProxy(JSON.stringify({ok: false, code: 'AUTH_REQUIRED', detail: 'x'})), false, 'the service\'s answer: it did');
  // A tavern that answers with its own page (an older app's) is told so, and told what can be done, without being
  // told that it has no such feature.
  const older = throughTavern(async () => new Response(ownPage, {status: 200, headers: {'content-type': 'text/html'}}));
  await assert.rejects(older.synthesize(buildRequest('breeze', connection(), role, line)), error => {
    assert.match(error.message, /酒馆的转发返回的是网页/);
    assert.doesNotMatch(error.message, /没有这个功能|没有转发功能/);
    assert.match(error.message, /更新酒馆/);
    assert.match(error.message, /中转/);
    return true;
  });
  // Nothing is kept that names a tavern as one without forwarding.
  assert.equal(P.BREEZE_TAURI_NOTE, undefined);
});

test('an answer that is not a sound is refused', async () => {
  // JSON with a success status: said so, not played as noise.
  await assert.rejects(throughTavern(async () => json({ok: true})).synthesize(buildRequest('breeze', connection(), role, {text: '你好。'})), /未返回音频/);
  assert.throws(() => audioBlob(new Uint8Array(), {format: 'mp3_24000_128', sampleRate: 24000, channels: 1}), /没有返回音频/);
  // pcm is wrapped as a wav at the rate the format names.
  const wav = audioBlob(new Uint8Array(64), {format: 'pcm_24000', sampleRate: 24000, channels: 1});
  assert.equal(wav.type, 'audio/wav');
  assert.equal(wav.size, 44 + 64);
});

test('the models are read from the service, the way its lines are sent', async () => {
  const seen = [];
  const providers = throughTavern(async (url, init) => {
    seen.push([url, init.headers['xi-api-key']]);
    return json([{model_id: 'breeze-tts-2', name: 'Breeze TTS 2'}, {model_id: 'breeze-tts-2-multilingual', name: 'Breeze TTS 2 Multilingual'}, {model_id: 'bad id', name: 'No'}, 'x']);
  });
  const found = await providers.voiceModels('breeze', connection());
  assert.equal(found.source, 'official');
  assert.deepEqual(found.models.map(m => m.id), ['breeze-tts-2', 'breeze-tts-2-multilingual']);
  assert.deepEqual(seen, [['https://api.breeze.blue/v1/models', 'brz_one']]);
  // Read once: the list is kept for half an hour, and a model written by hand is kept with it.
  assert.deepEqual((await providers.voiceModels('breeze', connection({model: 'breeze-tts-2-multilingual'}))).models.map(m => m.id), ['breeze-tts-2', 'breeze-tts-2-multilingual']);
  assert.equal(seen.length, 1);
  assert.deepEqual(mergeVoiceModels('breeze', ['breeze-tts-2'], [], 'my-own-model').map(m => m.id), ['breeze-tts-2', 'my-own-model']);
  // A refusal, or a list that is not one: the shipped models stay, and the reason is told.
  assert.match((await throughTavern(async () => refused('AUTH_REQUIRED', 401)).voiceModels('breeze', connection())).note, /模型目录读取失败/);
  assert.match((await throughTavern(async () => json({data: []})).voiceModels('breeze', connection())).note, /模型目录不是列表/);
  const empty = await throughTavern(async () => json([])).voiceModels('breeze', connection());
  assert.match(empty.note, /未返回可识别的语音模型/);
  assert.deepEqual(empty.models.map(m => m.id), ['breeze-tts-2', 'breeze-tts-2-multilingual'], 'the shipped models stay');
  // Without a key there is nothing to ask with.
  assert.match((await new Providers().voiceModels('breeze', connection())).note, /请先填写 Breeze Blue 的 API Key/);
  assert.deepEqual(parseVoiceModels('breeze', [{model_id: 'breeze-tts-2', name: 'Breeze TTS 2'}]).map(m => m.name), ['Breeze TTS 2']);
});

test('the voices are read a page at a time, with what each says about itself', async () => {
  const seen = [];
  const providers = throughTavern(async url => {
    seen.push(url);
    return url.includes('next_page_token=p2')
      ? json({voices: [{voice_id: 'voc_2', name: 'Mei'}], has_more: false, next_page_token: null, total: 80, page: 2, page_size: 100})
      : json({voices: [{voice_id: 'voc_1', name: 'Ling', language_code: 'zh', gender: 'female', age: 'young', tone: ['warm', 'gentle'], accent: null}, {name: 'No id'}, {voice_id: 7}], has_more: true, next_page_token: 'p2', total: 80, page: 1, page_size: 100});
  });
  const first = await providers.voices('breeze', connection(), {search: 'lin'});
  assert.deepEqual(first.voices, [{id: 'voc_1', name: 'Ling', info: 'ZH · 女声 · 青年 · warm · gentle'}]);
  assert.equal(first.more, true);
  assert.equal(first.token, 'p2');
  assert.equal(first.note, '共 80 个音色');
  const second = await providers.voices('breeze', connection(), {page: 1, token: 'p2'});
  assert.deepEqual(second.voices, [{id: 'voc_2', name: 'Mei', info: ''}]);
  assert.equal(second.more, false);
  assert.deepEqual(seen, [
    'https://api.breeze.blue/v1/voices?page_size=100&page=1&search=lin',
    'https://api.breeze.blue/v1/voices?page_size=100&next_page_token=p2',
  ]);
  assert.equal(breezeVoiceInfo({language_code: 'en', gender: 'male', age: 'old', accent: 'british'}), 'EN · 男声 · 老年 · british');
  await assert.rejects(throughTavern(async () => json({items: []})).voices('breeze', connection()), /音色列表格式不符/);
  await assert.rejects(throughTavern(async () => refused('AUTH_REQUIRED', 401)).voices('breeze', connection()), /音色读取失败/);
});

test('the balance is in credits, as Breeze Blue counts them', async () => {
  const providers = throughTavern(async url => {
    assert.equal(url, 'https://api.breeze.blue/v1/balance');
    return json({balance: 1234.5, balance_millicredits: 1234500, settlement_pending: true, settlement_interval_seconds: 60, topups: []});
  });
  assert.deepEqual(await providers.balance('breeze', connection()), {engine: 'breeze', kind: 'credit', credit: 1234.5, pending: true});
  assert.equal((await throughTavern(async () => json({balance: 0})).balance('breeze', connection())).credit, 0);
  assert.equal((await throughTavern(async () => json({balance: 0})).balance('breeze', connection())).pending, false);
  await assert.rejects(throughTavern(async () => json({credit: 5})).balance('breeze', connection()), /余额格式不符/);
  await assert.rejects(throughTavern(async () => refused('AUTH_REQUIRED', 401)).balance('breeze', connection()), /余额读取失败/);
});

test('a relay carries the key and the address as written', async () => {
  const seen = [];
  const providers = new Providers(async (url, init) => {
    seen.push([url, init.headers['xi-api-key']]);
    if (url.includes('/text-to-speech/')) return sound();
    if (url.endsWith('/v1/models')) return json([{model_id: 'breeze-tts-2', name: 'Breeze TTS 2'}]);
    if (url.includes('/v1/voices')) return json({voices: [], has_more: false, next_page_token: null, total: 0, page: 1, page_size: 100});
    if (url.endsWith('/v1/balance')) return json({balance: 5});
    throw Error('unexpected ' + url);
  });
  providers.setKey('breeze', 'brz_one');
  // The relay's address may be written with Breeze's own /v1: it is a base, and the version is not repeated.
  const own = connection({url: 'https://tts.example.workers.dev/v1/'});
  await providers.synthesize(buildRequest('breeze', own, role, {text: '你好。'}));
  await providers.balance('breeze', own);
  await providers.voiceModels('breeze', own);
  await providers.voices('breeze', own);
  assert.deepEqual(seen.map(([url]) => url).sort(), [
    'https://tts.example.workers.dev/v1/balance',
    'https://tts.example.workers.dev/v1/models',
    'https://tts.example.workers.dev/v1/text-to-speech/voc_abc123?output_format=mp3_24000_128',
    'https://tts.example.workers.dev/v1/voices?page_size=100&page=1',
  ]);
  assert.ok(seen.every(([, key]) => key === 'brz_one'));
});

test('the card shows its tags, its note, its glow, and a reading rule the story model can follow', () => {
  const tags = P.tags('breeze', 'breeze-tts-2');
  assert.equal(tags.length, 22 + 34);
  assert.deepEqual(tags.slice(0, 2), ['「开心」', '「悲伤」']);
  assert.ok(tags.includes('[叹气]') && tags.includes('[冷笑]'));
  assert.equal(BREEZE_TAGS_ZH.length, 34);
  assert.equal(new Set(BREEZE_TAGS_ZH).size, 34);
  assert.match(P.tagNote('breeze', 'breeze-tts-2'), /方括号声音标签/);
  assert.equal(P.tagNote('breeze', 'breeze-tts-2'), P.tagNote('breeze', 'breeze-tts-2-multilingual'));
  assert.equal(FLOAT_GLOW.breeze, '95,184,201');
  assert.match(readFileSync(new URL('../floating.css', import.meta.url), 'utf8'), /data-engine=breeze\][^\n]*--glow-rgb:95,184,201/);
  // A role's own speed is sent as Breeze's speed.
  assert.equal(roleSpeechSpeed({engine: 'breeze', model: 'breeze-tts-2', bindings: {breeze: {speed: 1.4}}}, connection()).value, 1.4);
  assert.equal(buildRequest('breeze', connection(), {voice: 'voc_abc123', model: 'breeze-tts-2', bindings: {breeze: {speed: 1.4}}}, {text: '好。'}).body.voice_settings.speed, 1.4);

  const block = PROMPT_BLOCKS.find(b => b.id === 'voice-rules');
  assert.ok(block.parts.some(p => p.key === 'breeze' && p.label === 'Breeze Blue'));
  const state = freshState();
  state.routes.push({id: 'r1', name: '诺亚', engine: 'breeze', voice: 'voc_abc', model: 'breeze-tts-2'});
  const rule = modelRules(state);
  assert.match(rule, /诺亚（Breeze Blue breeze-tts-2）/);
  assert.match(rule, /\[叹气\]/);
  const part = promptText({}, 'voice-rules', 'breeze', {'标签': '[叹气]'});
  assert.match(part, /语音指令发给 Breeze Blue/);
  assert.ok(!part.includes('{{'), 'every slot of the rule is filled');
  // Its voices may be kept in the 候选音色池.
  const pool = normalizePool([{engine: 'breeze', voice: 'voc_abc', name: 'Ling', gender: 'female'}]);
  assert.equal(pool.length, 1);
  assert.equal(pool[0].engine, 'breeze');
});
test('Breeze Blue has its own card colours in every palette, so nothing drawn for it is left see-through', () => {
  // Cards and the voice ID card take their colours from [data-engine=breeze]: --e, --e-ink, --e-soft, --e-btn and
  // --e-on. Without them the card's background is not a colour at all, so the card under it shows through, and its
  // white text stands on the page.
  const phone = readFileSync(new URL('../ui/phone.css', import.meta.url), 'utf8');
  const skins = readFileSync(new URL('../ui/skins.css', import.meta.url), 'utf8');
  const parts = ['', '-ink', '-soft', '-btn', '-on'];
  const linesWithAll = text => text.split(/\r?\n/).filter(line => parts.every(part => new RegExp(`--breeze${part}\\s*:`).test(line)));
  assert.equal(linesWithAll(phone).length, 2, 'light and dark, each on one line');
  assert.equal(linesWithAll(skins).length, 2, 'aero light and aero dark, each on one line');
  assert.ok(phone.includes('[data-engine=breeze]{--e:var(--breeze);--e-ink:var(--breeze-ink);--e-soft:var(--breeze-soft);--e-btn:var(--breeze-btn);--e-on:var(--breeze-on)}'), 'the card rule, as the other engines have it');
  // The name on the card is not white on white: every palette pairs a button colour with a text colour of its own.
  for (const line of [...linesWithAll(phone), ...linesWithAll(skins)]) {
    assert.match(line, /--breeze-btn:\S+;/);
    assert.match(line, /--breeze-on:\S+;/);
  }
});

