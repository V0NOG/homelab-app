const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('dock choices remove shortcuts while preserving every Read shelf and the Notifications inbox', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { tabbar, pageTabs, rootActs, selectedPageTab };' + source.slice(end), context);
  context.window.Alpine = { store: () => ({ mobileDockChoices: { watch: false, music: false, books: false, manga: true } }) };
  const phone = context.window.test;
  const dock = phone.tabbar();
  assert.match(dock, /data-act="tab:home"/);
  assert.match(dock, /data-act="tab:read" data-p="seg:manga"/);
  assert.doesNotMatch(dock, /tab:watch|tab:music|seg:books/);
  assert.match(phone.pageTabs('read', { seg: 'manga' }), /Books.*Manga.*Audiobooks/s);
  assert.equal(phone.selectedPageTab('read', { seg: 'audio' }), 'audio');
  assert.ok(phone.rootActs('home').some(action => action.go === 'bell'));
});
