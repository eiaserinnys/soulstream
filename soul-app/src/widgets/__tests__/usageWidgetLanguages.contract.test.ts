import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../..');
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const widgetDirectory = 'targets/usage-widget';
const languages = ['ko', 'en', 'ja', 'zh-Hans'] as const;
const hangul = /[가-힣]/;

const currentKoreanWidgetText = {
  title: '주간 사용량',
  signInTitle: '앱에서 로그인 필요',
  signInDetail: '앱을 열고 로그인하면 위젯에 연결됩니다.',
  serverPendingTitle: '서버 대기 중',
  serverPendingDetail: '사용량 서버가 준비되면 자동으로 갱신됩니다.',
  connectionErrorTitle: '연결 오류',
  connectionErrorDetail: '마지막 성공 데이터가 아직 없습니다.',
  firstCollectionDetail: '첫 사용량 수집을 기다리고 있습니다.',
  noLimits: '표시할 주간 한도가 없습니다.',
  waitingForUpdate: '갱신 대기 중',
  updated: '{time} 갱신',
  lastUpdated: '마지막 {time} 갱신',
  offline: '연결 오류 · 마지막 {time} 갱신',
  offlineWaiting: '연결 오류 · 갱신 대기 중',
  days: '{days}일',
  daysHours: '{days}일 {hours}시간',
  hours: '{hours}시간',
  minutes: '{minutes}분',
  release: '{time} 해제 예정',
};

const swiftTableName = { ko: 'ko', en: 'en', ja: 'ja', 'zh-Hans': 'zhHans' } as const;

function widgetTable(source: string, language: (typeof languages)[number]) {
  const start = source.indexOf(`static let ${swiftTableName[language]} = UsageWidgetStrings(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const block = source.slice(start, source.indexOf('\n    )', start));
  return Object.fromEntries([...block.matchAll(/^\s+(\w+): "((?:[^"\\]|\\.)*)",?(?:\s*\/\/ i18n-ko)?$/gm)]
    .map((match) => [match[1], match[2]]));
}

const placeholders = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort();

const swiftStringLiterals = (source: string) => source.split('\n')
  .flatMap((line) => [...line.split('//')[0].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]));

test('위젯 글 표는 네 언어의 키와 자리표시가 같고 ko는 지금 원문이며 다른 언어에는 한글이 없다', () => {
  const source = read(`${widgetDirectory}/UsageWidgetStrings.swift`);
  const tables = Object.fromEntries(languages.map((language) => [language, widgetTable(source, language)]));

  expect(tables.ko).toEqual(currentKoreanWidgetText);
  for (const language of languages) {
    expect(Object.keys(tables[language])).toEqual(Object.keys(currentKoreanWidgetText));
    for (const [key, value] of Object.entries(tables[language])) {
      expect([key, placeholders(value)]).toEqual([key, placeholders(tables.ko[key])]);
      if (language !== 'ko') expect([key, value, hangul.test(value)]).toEqual([key, value, false]);
    }
  }
  expect(source).toContain('"M/d HH:mm"');
  expect(source).toContain('"ko_KR"');
});

test('위젯 Swift의 한글 문자열은 ko 표 밖에 없고 앱이 쓰는 언어 키와 기기 언어를 읽는다', () => {
  const swiftFiles = fs.readdirSync(path.join(root, widgetDirectory)).filter((file) => file.endsWith('.swift'));
  const allSources = swiftFiles.map((file) => read(`${widgetDirectory}/${file}`)).join('\n');
  const strings = read(`${widgetDirectory}/UsageWidgetStrings.swift`);
  const koStart = strings.indexOf('static let ko = UsageWidgetStrings(');
  const koEnd = strings.indexOf('\n    )', koStart);

  for (const file of swiftFiles) {
    const source = read(`${widgetDirectory}/${file}`);
    const outsideKo = file === 'UsageWidgetStrings.swift' ? source.slice(0, koStart) + source.slice(koEnd) : source;
    expect([file, swiftStringLiterals(outsideKo).filter((value) => hangul.test(value))]).toEqual([file, []]);
  }
  expect(allSources).toContain('"usageWidget.language"');
  expect(allSources).toContain('Locale.preferredLanguages');
});

const currentKoreanSystemText: Record<string, string> = {
  'Weekly usage': '주간 사용량',
  'Shows weekly Claude·Fable·Codex·Antigravity usage by node.': '노드별 Claude·Fable·Codex·Antigravity 주간 사용량을 표시합니다.',
  Node: '노드',
  'Choose the node the widget shows first.': '위젯에서 처음 표시할 노드를 선택합니다.',
  'Default node': '기본 노드',
  'Previous node': '이전 노드',
  'Next node': '다음 노드',
  'Current node': '현재 노드',
};

const stringsFile = (relativePath: string) => Object.fromEntries(
  [...read(relativePath).matchAll(/^"((?:[^"\\]|\\.)*)" = "((?:[^"\\]|\\.)*)";$/gm)].map((match) => [match[1], match[2]]),
);

test('시스템이 그리는 위젯 글은 네 언어 자원 파일의 키가 같고 Swift가 그 키를 쓴다', () => {
  const swift = ['UsageWidget.swift', 'UsageWidgetIntents.swift'].map((file) => read(`${widgetDirectory}/${file}`)).join('\n');
  for (const language of languages) {
    const localizable = stringsFile(`${widgetDirectory}/${language}.lproj/Localizable.strings`);
    const infoPlist = stringsFile(`${widgetDirectory}/${language}.lproj/InfoPlist.strings`);
    expect(Object.keys(localizable).sort()).toEqual(Object.keys(currentKoreanSystemText).sort());
    expect(Object.keys(infoPlist)).toEqual(['CFBundleDisplayName']);
    if (language === 'ko') {
      expect(localizable).toEqual(currentKoreanSystemText);
      expect(infoPlist).toEqual({ CFBundleDisplayName: '주간 사용량' });
    } else {
      expect(Object.values({ ...localizable, ...infoPlist }).filter((value) => hangul.test(value))).toEqual([]);
    }
  }
  for (const key of Object.keys(currentKoreanSystemText)) expect(swift).toContain(`"${key}"`);
  expect(read(`${widgetDirectory}/expo-target.config.js`)).toContain("displayName: '주간 사용량'");
});

test('앱 권한 문구 locales는 네 언어 키가 같고 ko는 지금 Info.plist에 들어가는 글이다', () => {
  const expo = JSON.parse(read('app.json')).expo;
  expect(expo.locales).toEqual(Object.fromEntries(languages.map((language) => [language, `./locales/${language}.json`])));
  const audio = expo.plugins.find((plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-audio');
  const currentKorean = {
    NSMicrophoneUsageDescription: audio[1].microphonePermission,
    NSCameraUsageDescription: 'Allow Soulstream to access your camera',
    NSPhotoLibraryUsageDescription: 'Allow Soulstream to access your photos',
    NSFaceIDUsageDescription: 'Allow Soulstream to access your Face ID biometric data.',
  };
  expect(currentKorean.NSMicrophoneUsageDescription).toBe('녹음 기능을 사용하려면 마이크 접근 권한이 필요합니다.');
  for (const language of languages) {
    const locale = JSON.parse(read(`locales/${language}.json`));
    expect(Object.keys(locale)).toEqual(['ios']);
    expect(Object.keys(locale.ios).sort()).toEqual(Object.keys(currentKorean).sort());
    if (language === 'ko') expect(locale.ios).toEqual(currentKorean);
    else expect(Object.values(locale.ios as Record<string, string>).filter((value) => hangul.test(value))).toEqual([]);
  }
});
