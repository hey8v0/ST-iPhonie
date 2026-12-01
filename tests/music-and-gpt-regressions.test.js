import test from 'node:test';
import assert from 'node:assert/strict';
import {TTSBackend} from '../core/backend.js';
import {goId, GO_MUSIC, readGoId} from '../core/go-music.js';
import {drawPromptPlan, planRequest} from '../core/draw.js';
import {freshState, normalizeSettings} from '../core/state.js';
import {RequestLog} from '../core/request-log.js';
import {createMusicHost} from '../host-music.js';

const source = {id:'go', kind:GO_MUSIC, base:'http://127.0.0.1:8080', enabled:true, name:'Go Music', platforms:['netease','qq']};
const song = {id:'42', source:'netease', name:'晴天', artist:'周杰伦', duration:269, extra:{quality:'standard'}};
const hint = {title:song.name, artist:song.artist};
const ok = data => ({code:200, msg:'success', data});
const json = (data, status = 200) => new Response(JSON.stringify(data), {status});

function fakeMusic(transport) {
  return Object.assign(Object.create(TTSBackend.prototype), {
    assertOpen() {},
    settings:{music:{sources:[source]}},
    musicTransport:transport
  });
}

test('Go Music preserves platform filters and reads song and group results', async () => {
  const album = {id:5, source:'netease', name:'叶惠美'};
  const music = fakeMusic(async url => {
    const request = new URL(url);
    assert.equal(request.pathname, '/api/v1/music/search');
    assert.deepEqual(request.searchParams.getAll('sources'), ['netease','qq']);
    if (request.searchParams.get('type') === 'album') return json(ok({albums:[album]}));
    assert.equal(request.searchParams.get('q'), '晴天');
    return json(ok({songs:[song, null, {id:9, name:'没有平台'}]}));
  });
  const {songs, errors} = await music.searchMusic('晴天');
  assert.deepEqual(errors, []);
  assert.deepEqual(readGoId(songs[0].id), {id:'42', platform:'netease', duration:269, extra:song.extra});
  assert.equal(songs.length, 1);
  const {groups} = await music.searchMusic('叶惠美', '', {kind:'album'});
  assert.equal(groups[0].name, album.name);
  assert.equal(groups[0].platform, 'netease');
});

test('Go Music distinguishes no results, a flat result, and an incompatible response', async () => {
  const search = data => fakeMusic(async () => json(ok(data))).searchMusic('晴天');
  const empty = await search({songs:null});
  assert.deepEqual(empty.songs, []);
  assert.deepEqual(empty.errors, []);
  assert.equal((await search([song])).songs.length, 1);
  assert.match((await search({unexpected:[song]})).errors[0].message, /格式不兼容/);
  assert.match((await search({songs:[{title:'晴天'}]})).errors[0].message, /格式不兼容/);
});

test('Go Music search retains HTTP 500 details on direct and proxied responses', async () => {
  for (const proxy of [false, true]) {
    const music = fakeMusic(async url => {
      if (proxy && !url.startsWith('/proxy/')) throw new TypeError('Failed to fetch');
      return json({code:500, msg:'网易云请求超时 Cookie: MUSIC_U=private'}, 500);
    });
    const log = new RequestLog();
    music.musicTransport = log.fetch(music.musicTransport, '音乐音源');
    const {errors} = await music.searchMusic('晴天');
    assert.match(errors[0].message, /HTTP 500.*网易云请求超时/);
    assert.doesNotMatch(errors[0].message, /private/);
    assert.match(JSON.stringify(log.list()), /网易云请求超时/);
    assert.doesNotMatch(JSON.stringify(log.list()), /private/);
  }
});

test('account and recommended playlists retain song metadata through the playback request', async () => {
  const queried = [];
  const music = fakeMusic(async url => {
    const {pathname, searchParams} = new URL(url);
    queried.push(pathname);
    if (pathname.endsWith('/playlist/detail')) {
      const {source: platform, ...row} = song;
      return json(ok([row]));
    }
    assert.equal(searchParams.get('id'), song.id);
    assert.equal(searchParams.get('source'), song.source);
    assert.deepEqual(JSON.parse(searchParams.get('extra')), song.extra);
    return json(ok({url:'https://example.test/audio.mp3'}));
  });
  for (const id of ['profile:favorites', '5678']) {
    const {songs} = await music.groupSongs(source.id, 'playlist', goId({id, source:song.source}));
    const link = await music.musicLink(source.id, songs[0].id, hint);
    assert.equal(new URL(link).pathname, '/api/v1/music/stream');
    assert.deepEqual(JSON.parse(new URL(link).searchParams.get('extra')), song.extra);
  }
  assert.deepEqual(queried, ['/api/v1/playlist/detail','/api/v1/music/url','/api/v1/playlist/detail','/api/v1/music/url']);
});

test('Go Music preserves alternate metadata and keeps resolution errors visible', async () => {
  const alternate = {...song, id:'43', source:'qq', extra:{mid:'abc'}};
  const make = answer => fakeMusic(async url => url.includes('/music/url?')
    ? json({code:500, msg:'上游连接失败'}, 500)
    : answer());
  const music = make(() => json(alternate));
  const link = await music.musicLink(source.id, goId(song), hint);
  const params = new URL(link).searchParams;
  assert.equal(params.get('source'), 'qq');
  assert.deepEqual(JSON.parse(params.get('extra')), alternate.extra);
  assert.match(music.musicNote(link), /QQ 音乐/);
  const failed = make(() => json({error:'no playable match'}, 404));
  await assert.rejects(failed.musicLink(source.id, goId(song), hint), /HTTP 500.*上游连接失败.*别的平台也没找到/);
  const unavailable = make(() => json({error:'service unavailable'}, 503));
  await assert.rejects(unavailable.musicLink(source.id, goId(song), hint), /换源失败.*HTTP 503/);
});

test('Go Music audio element failure identifies the stream stage', async () => {
  class FailingAudio extends EventTarget {
    async play() { throw new DOMException('Media format error', 'NotSupportedError'); }
  }
  const backend = {emit() {}, musicLink:async () => source.base + '/api/v1/music/stream', searchMusic:async () => ({songs:[]})};
  const host = createMusicHost({settings:() => ({music:{sources:[source]}}), backend, AudioClass:FailingAudio});
  await assert.rejects(host.playList([{origin:'source', source:source.id, songId:goId(song), ...hint}]), /已返回播放链接.*没能播放音频流/);
});

const picture = {prompt:'watercolor, blue sky', characters:[], quote:{params:{width:1024,height:1024}}};
const refs = [{image:'AQID', type:'image/png', role:true, label:'Char'}];
function fakeGpt(fetch) {
  return Object.assign(Object.create(TTSBackend.prototype), {
    settings:{draw:{gpt:{url:'https://example.test/v1', model:'gpt-image-test', quality:'auto'}}},
    imageFetch:fetch,
    gptKey:'test-key'
  });
}
const gptImage = () => json({data:[{b64_json:'AQID'}]});

test('GPT uses text generation without adding imagery instructions when actual refs are absent', async () => {
  const engine = fakeGpt(async (url, init) => {
    assert.equal(url, 'https://example.test/v1/images/generations');
    assert.equal(init.headers['Content-Type'], 'application/json');
    const {prompt} = JSON.parse(init.body);
    assert.match(prompt, /character reference sheet/);
    assert.match(prompt, /with no text, no captions, and no watermark\./);
    assert.doesNotMatch(prompt, /attached|person in image|to the picture|the picture/);
    return gptImage();
  });
  const made = await engine.drawWithEngine('gpt', {...picture, prompt:'watercolor character reference sheet', refs:[{label:'absent'}], characters:[{image:1,prompt:'blue eyes'}]});
  assert.equal(made.refs, 0);
});

test('GPT checks explicit missing references before any request and attaches real references', async () => {
  let called = 0;
  const engine = fakeGpt(async (url, init) => {
    called++;
    assert.equal(url, 'https://example.test/v1/images/edits');
    assert.equal(init.body.get('image').size, 3);
    assert.match(init.body.get('prompt'), /One reference image is attached/);
    return gptImage();
  });
  for (const prompt of ['watercolor, use the attached reference image', 'matching the reference image', '保持参考图画风', '按参考图描绘，阴天', 'blue sky, as in image 1']) {
    await assert.rejects(engine.drawWithEngine('gpt', {...picture,prompt}), /没有可用的图片/);
  }
  assert.equal(called, 0);
  const made = await engine.drawWithEngine('gpt', {...picture, prompt:'use the attached reference image', refs});
  assert.equal(made.refs, 1);
  assert.equal(called, 1);
});

test('GPT missing-reference responses report what was actually sent with no automatic retry', async () => {
  let calls = 0;
  const engine = fakeGpt(async () => {
    calls++;
    return json({error:{message:'The prompt refers to a reference image, but the request did not include one.'}}, 400);
  });
  await assert.rejects(engine.drawWithEngine('gpt', picture), /报告缺少参考图.*没有可用的图片/);
  await assert.rejects(engine.drawWithEngine('gpt', {...picture,refs,roles:true}), /已在改图请求中附上 1 张图片/);
  assert.equal(calls, 2);
  const uploadEngine = fakeGpt(async () => json({error:{message:"Please upload the reference image you'd like me to use, and I can proceed with the requested 2:3 portrait composition."}}, 400));
  await assert.rejects(uploadEngine.drawWithEngine('gpt', {...picture,refs,roles:true}), /已在改图请求中附上 1 张图片.*images\/edits/);
});

test('GPT still falls back for a relay that explicitly lacks automatic character reference editing', async () => {
  const routes = [];
  const engine = fakeGpt(async (url, init) => {
    routes.push(new URL(url).pathname);
    if (url.endsWith('/edits')) return json({error:{message:'no route'}}, 404);
    assert.doesNotMatch(JSON.parse(init.body).prompt, /image is attached/);
    return gptImage();
  });
  const made = await engine.drawWithEngine('gpt', {...picture,refs,roles:true});
  assert.equal(made.dropped, true);
  assert.deepEqual(routes, ['/v1/images/edits','/v1/images/generations']);
});

test('only GPT story planning requests self-contained image descriptions', () => {
  const settings = normalizeSettings(freshState());
  const phrase = /实际参考图由插件在出图时附上/;
  Object.assign(settings.draw, {enabled:true,mode:'inline',engine:'gpt'});
  assert.match(drawPromptPlan(settings).map(p => p.text).join('\n'), phrase);
  assert.match(planRequest(settings, {message:'她撑开了伞。'})[0].content, phrase);
  settings.draw.engine = 'nai';
  assert.doesNotMatch(drawPromptPlan(settings).map(p => p.text).join('\n'), phrase);
  assert.doesNotMatch(planRequest(settings, {message:'她撑开了伞。'})[0].content, phrase);
});
