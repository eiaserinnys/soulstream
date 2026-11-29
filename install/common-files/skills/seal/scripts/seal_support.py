"""I/O, schema, image metadata and packet formatting for seal.py.

기준본 검사와 기존 scope 매칭을 함께 두기 위해 500줄을 넘긴다.
"""
import glob
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import time
from datetime import datetime, timezone

import yaml

LABELS = ('기계 통과', '미통과', '확인 미완료')


def run(args, cwd=None, timeout=600):
    start = time.monotonic()
    try:
        p = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           text=True, errors='replace', timeout=timeout)
        return p.returncode, p.stdout, time.monotonic() - start
    except subprocess.TimeoutExpired as exc:
        output = exc.stdout or b''
        if isinstance(output, bytes):
            output = output.decode('utf-8', 'replace')
        return 124, output + '\n시간 한도 초과', time.monotonic() - start


def load_spec(path):
    raw = Path(path).read_bytes()
    return yaml.safe_load(raw), hashlib.sha256(raw).hexdigest()


def validate(s):
    errors = []
    if not isinstance(s, dict):
        return ['기준본: mapping 필요']
    def need(value, kind, key):
        if not isinstance(value, kind) or (kind is str and not value.strip()):
            errors.append(key)
            return False
        return True
    for key in ('unit', 'card', 'goal', 'repo', 'base'):
        need(s.get(key), str, key)
    for key in ('scope', 'artifacts', 'also_read'):
        if key not in s and key != 'scope':
            continue
        if need(s.get(key), list, key):
            for i, value in enumerate(s[key]):
                need(value, str, f'{key}[{i}]')
    def commands(value, key):
        if not need(value, list, key):
            return
        for i, cmd in enumerate(value):
            loc = f'{key}[{i}]'
            if not need(cmd, dict, loc):
                continue
            for field in ('name', 'run'):
                need(cmd.get(field), str, f'{loc}.{field}')
            if 'heavy' in cmd:
                need(cmd['heavy'], bool, f'{loc}.heavy')
            if 'timeout_sec' in cmd and (type(cmd['timeout_sec']) not in (int, float) or cmd['timeout_sec'] <= 0):
                errors.append(f'{loc}.timeout_sec')
    commands(s.get('verify'), 'verify')
    ci = s.get('ci')
    if need(ci, dict, 'ci'):
        if ci.get('mode') not in ('github', 'none'):
            errors.append('ci.mode')
        if (ci.get('mode') == 'github' or 'timeout_min' in ci) and (
                type(ci.get('timeout_min')) not in (int, float) or ci['timeout_min'] <= 0):
            errors.append('ci.timeout_min')
    if 'deploy' in s and need(s['deploy'], dict, 'deploy'):
        d = s['deploy']
        if 'served_commit' in d:
            # 이 판은 서빙 커밋 조회를 싣지 않는다. 칸이 있으면 틀린 키로 짚는다.
            errors.append('deploy.served_commit')
        if 'post_check' in d:
            commands(d['post_check'], 'deploy.post_check')
        if 'artifacts' in d and need(d['artifacts'], list, 'deploy.artifacts'):
            for value in d['artifacts']:
                need(value, str, 'deploy.artifacts[]')
    return errors


def fenced(text):
    fence = '`' * max(3, max((len(m[0]) + 1 for m in re.finditer(r'`+', text)), default=3))
    return f'{fence}\n{text}\n{fence}\n'


def image_size(path):
    try:
        from PIL import Image
    except ImportError:
        with path.open('rb') as f:
            header = f.read(24)
            if header.startswith(b'\x89PNG\r\n\x1a\n'):
                return struct.unpack('>II', header[16:24])
            if header[:2] != b'\xff\xd8':
                raise ValueError('PNG/JPEG 아님')
            f.seek(2)
            while True:
                byte = f.read(1)
                if not byte:
                    raise ValueError('JPEG 치수 없음')
                if byte != b'\xff':
                    continue
                marker = f.read(1)
                while marker == b'\xff':
                    marker = f.read(1)
                if marker in (b'\xd8', b'\xd9'):
                    continue
                length = struct.unpack('>H', f.read(2))[0]
                if marker[0] in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    _, height, width = struct.unpack('>BHH', f.read(5))
                    return width, height
                f.seek(length - 2, 1)
    else:
        with Image.open(path) as img:
            return img.size


def svg_to_png(path, dest_dir):
    """SVG를 PNG로 바꾼다. (PNG 경로)를 돌려주고, 못 하면 RuntimeError에 까닭을 담는다."""
    try:
        import fitz
    except ImportError:
        raise RuntimeError('pymupdf 없음') from None
    dest_dir.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha1(str(path.resolve()).encode()).hexdigest()[:8]
    dest = dest_dir / f'{path.stem}-{digest}.png'
    try:
        document = fitz.open(str(path))
        try:
            pixmap = document[0].get_pixmap(dpi=96)
            pixmap.save(str(dest))
        finally:
            document.close()
    except Exception as exc:
        raise RuntimeError(str(exc) or type(exc).__name__) from exc
    return dest


class Packet:
    def __init__(self, spec, mode, actual_hash, expected_hash):
        self.path = Path(spec).resolve()
        self.mode = mode
        self.actual_hash = actual_hash
        self.hash_ok = actual_hash == expected_hash
        self.fail = []
        self.incomplete = [] if self.hash_ok else ['기준본 해시 불일치']
        self.marks = {}
        self.truncated = []
        self.sections = []
        self.target = '미확인'
        self.branch = '해당 없음'
        self.pushed = '미확인'
        self.directory = self.path.parent
        state = self.directory / f'{mode}-state.json'
        self.previous = json.loads(state.read_text()) if state.exists() else {}
        old = list(self.directory.glob(f'{mode}-packet*.md'))
        if old:
            history = self.directory / 'history' / datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S.%fZ')
            history.mkdir(parents=True)
            for p in old + [self.directory / 'logs', state]:
                if p.exists():
                    shutil.move(str(p), history / p.name)
        (self.directory / 'logs').mkdir(exist_ok=True)

    def mark(self, number, item):
        self.marks.setdefault(number, [])
        if item not in self.marks[number]:
            self.marks[number].append(item)

    def log(self, name, output, limit=120):
        dest = self.directory / 'logs' / name
        dest.write_text(output)
        lines = output.splitlines()
        if len(lines) > limit:
            self.truncated.append(f'logs/{name}')
            return '\n'.join(lines[:limit//2] + [f'잘림: 전문 logs/{name}'] + lines[-limit//2:])
        return output

    def add(self, title, body):
        self.sections.append((title, f'## {title}\n\n{body}\n'))

    def commands(self, commands, cwd, prefix='verify'):
        entries = []
        for i, cmd in enumerate(commands, 1):
            timeout = cmd.get('timeout_sec', 600)
            # heavy 칸은 받아들이되 다른 명령과 똑같이 그대로 돌린다.
            rc, output, elapsed = run(['bash', '-c', cmd['run']], cwd, timeout)
            entries.append(f"### {cmd['name']}\n\n명령: {cmd['run']}\n\n종료 코드: {rc}, 시간: {elapsed:.2f}초\n\n" + fenced(self.log(f'{prefix}-{i}.log', output)))
            if rc:
                self.fail.append(f"{cmd['name']}: 종료 코드 {rc}")
        self.add('검증 명령' if prefix == 'verify' else '배포 뒤 확인', '\n'.join(entries) or '없음')

    def images(self, patterns, cwd):
        rows = ['| 경로 | 가로 | 세로 | 비율 | 바이트 |', '| :-- | --: | --: | --: | --: |']
        artifacts = self.directory / 'logs' / 'artifacts'
        for pattern in patterns:
            for name in sorted(glob.glob(str(Path(cwd) / pattern), recursive=True)):
                path = Path(name)
                if not path.is_file():
                    continue
                if path.suffix.lower() == '.svg':
                    try:
                        png = svg_to_png(path, artifacts)
                        w, h = image_size(png)
                    except (RuntimeError, OSError, ValueError, struct.error) as exc:
                        self.mark('3', str(path))
                        rows.append(f'| {path} (SVG를 PNG로 바꾸지 못함: {exc}. '
                                    f'PNG로 바꿔 걸거나 pymupdf를 설치하세요) | - | - | - | '
                                    f'{path.stat().st_size} |')
                        continue
                    self.mark('3', str(png))
                    rows.append(f'| {path} (PNG: {png}) | {w} | {h} | {w/h:.3f} | '
                                f'{path.stat().st_size} |')
                    continue
                self.mark('3', str(path))
                try:
                    w, h = image_size(path)
                    rows.append(f'| {path} | {w} | {h} | {w/h:.3f} | {path.stat().st_size} |')
                except (OSError, ValueError, struct.error) as exc:
                    self.incomplete.append(f'그림 {path}: PNG, JPEG, SVG만 받습니다 ({exc})')
        self.add('그림', '\n'.join(rows))

    def write(self, max_chars=20000):
        code = 2 if not self.hash_ok else 1 if self.fail else 2 if self.incomplete else 0
        new = [f'{k}: {item}' for k, items in self.marks.items() for item in items if item not in self.previous.get('marks', {}).get(k, [])]
        # Bound atomic sections before constructing the header so every cut is visible.
        bounded = []
        for i, (title, section) in enumerate(self.sections):
            if len(section) > max_chars // 2:
                name = f'section-{i}.log'
                (self.directory / 'logs' / name).write_text(section)
                self.truncated.append(f'logs/{name}')
                section = section[:max_chars // 2] + f'\n\n잘림: 전문 logs/{name}\n'
            bounded.append((title, section))
        self.sections = bounded
        header = f'{LABELS[code]}\n\n까닭: ' + ('; '.join(self.fail + self.incomplete) or '모든 기계 검사 통과')
        header += f'\n\n대상 커밋: {self.target}\n브랜치: {self.branch}'
        if self.mode != 'deploy':
            header += f'\n푸시 여부: {self.pushed}'
        header += f'\n\n기준본: {self.path}\nsha256: {self.actual_hash}\n해시 대조: {"일치" if self.hash_ok else "불일치"}'
        header += f'\n\n실행 호스트: {os.uname().nodename}\n지역 시각: {datetime.now().astimezone().isoformat()}'
        header += '\n\n## Opus가 볼 것\n\n'
        labels = {'1': '시험 파일이 아닌 새 파일', '2': '선언 이름의 변경분 밖 사용처', '3': '산출물 그림', '4': 'scope 밖 파일', '5': '시험 약화'}
        header += '\n'.join(f'- 눈으로 볼 것 표시 {k}: {labels[k]} ({len(v)}항목, 본문 참조)' for k, v in sorted(self.marks.items())) or '눈 표시 없음'
        if '5' in self.marks:
            header += '\n' + '\n'.join(f'  - 시험 약화: {item}' for item in self.marks['5'])
        header += '\n\n잘린 원출력: ' + (', '.join(self.truncated) or '없음')
        new_path = self.directory / 'logs' / 'new-marks.json'
        new_path.write_text(json.dumps(new, ensure_ascii=False, indent=2))
        header += '\n직전 봉인 대비 새 표시: ' + (f'{len(new)}항목 (logs/new-marks.json)' if new else '없음') + '\n\n'
        pages = ['']
        contents = []
        toc_reserve = sum(len(title) + 100 for title, _ in self.sections) + 100
        for title, section in self.sections:
            if pages[-1] and len(pages[-1]) + len(section) + len(header) + toc_reserve > max_chars:
                pages.append('')
            page = len(pages)
            filename = f'{self.mode}-packet{f"-{page}" if page > 1 else ""}.md'
            contents.append(f'- [{title}]({filename})')
            pages[-1] += section
        header += '## 쪽 목차\n\n' + '\n'.join(contents) + '\n\n'
        paths = []
        for i, body in enumerate(pages, 1):
            path = self.directory / f'{self.mode}-packet{f"-{i}" if i > 1 else ""}.md'
            path.write_text((header if i == 1 else f'{LABELS[code]}, {i}쪽\n\n') + body)
            paths.append(path)
        (self.directory / f'{self.mode}-state.json').write_text(json.dumps({'marks': self.marks, 'target': self.target}, ensure_ascii=False, indent=2))
        print(LABELS[code])
        for path in paths:
            print(path)
        return code


def run_record_paths(spec, mode):
    """런 기록은 단위 폴더(기준본의 부모) 맨 위에 둔다. logs/, 꾸러미, 상태 파일과 겹치지 않는다."""
    directory = Path(spec).resolve().parent
    return directory / f'run-{mode}.json', directory / f'run-{mode}.out'


def read_run_record(path):
    """런 기록을 읽는다. 없거나 깨져 읽을 수 없으면 None."""
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return None


def write_run_record(path, record):
    """wait가 반쯤 쓴 파일을 읽지 않도록 임시 파일을 바꿔치기한다."""
    temp = path.with_name(path.name + '.tmp')
    temp.write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n')
    os.replace(temp, path)


def process_alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def print_stdout_file(path):
    try:
        sys.stdout.write(path.read_text(errors='replace'))
    except OSError:
        pass


def print_running_hint(script, spec, mode):
    print('봉인이 뒤에서 도는 중')
    print('CI와 검증 명령은 봉인이 기다린다. 따로 조회하지 말고 아래 줄을 --wait-sec 없이 그대로 다시 부른다')
    print(f'python3 {script} wait --spec {Path(spec).resolve()} --mode {mode}')


def wait_for_run(script, spec, mode, wait_sec):
    """run-<mode>.json을 보고 그 런을 기다린다. 끝났으면 자식 출력과 종료 코드, 아직이면 3."""
    record_path, out_path = run_record_paths(spec, mode)
    record = read_run_record(record_path)
    if record is None:
        print(f'런 기록이 없음: {record_path}')
        return 2
    deadline = time.monotonic() + wait_sec
    while True:
        code = record.get('exit_code')
        if code is not None:
            print_stdout_file(out_path)
            return code
        if not process_alive(record.get('pid')):
            print(f'런 자식 프로세스가 결과 없이 사라짐(pid {record.get("pid")}): {record_path}')
            return 2
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            print_running_hint(script, spec, mode)
            return 3
        time.sleep(min(0.2, remaining))
        record = read_run_record(record_path) or record


def record_child_exit(spec, mode, code):
    record_path, _ = run_record_paths(spec, mode)
    record = read_run_record(record_path) or {}
    record['exit_code'] = code
    write_run_record(record_path, record)


def detach_run(script, mode, spec, command, wait_sec):
    """실제 봉인을 새 세션의 자식에게 맡기고 wait_sec까지 기다린다."""
    record_path, out_path = run_record_paths(spec, mode)
    existing = read_run_record(record_path)
    if existing and existing.get('exit_code') is None and process_alive(existing.get('pid')):
        return wait_for_run(script, spec, mode, wait_sec)
    try:
        with open(out_path, 'w') as out:
            child = subprocess.Popen(command, stdout=out, stderr=subprocess.STDOUT,
                                     start_new_session=True)
    except OSError as exc:
        print(f'확인 미완료: {exc}')
        return 2
    record = {'pid': child.pid, 'started_at': datetime.now(timezone.utc).isoformat(),
              'args': command, 'exit_code': None}
    write_run_record(record_path, record)
    try:
        code = child.wait(timeout=wait_sec)
    except subprocess.TimeoutExpired:
        print_running_hint(script, spec, mode)
        return 3
    latest = read_run_record(record_path)
    if latest is None or latest.get('exit_code') is None:
        record['exit_code'] = code
        write_run_record(record_path, record)
    print_stdout_file(out_path)
    return code


_STAR = '[^/]*'
_QUESTION = '[^/]'


def _segment_regex(part):
    """경로 마디 하나를 정규식으로 옮긴다. fnmatch.translate와 같은 규칙이고 '/'는 넘지 않는다."""
    out = []
    i, n = 0, len(part)
    while i < n:
        c = part[i]
        i += 1
        if c == '*':
            if not out or out[-1] != _STAR:
                out.append(_STAR)
        elif c == '?':
            out.append(_QUESTION)
        elif c == '[':
            j = i
            if j < n and part[j] == '!':
                j += 1
            if j < n and part[j] == ']':
                j += 1
            while j < n and part[j] != ']':
                j += 1
            if j >= n:
                out.append(r'\[')
                continue
            stuff = part[i:j]
            if '-' not in stuff:
                stuff = stuff.replace('\\', r'\\')
            else:
                chunks = []
                k = i + 2 if part[i] == '!' else i + 1
                while True:
                    k = part.find('-', k, j)
                    if k < 0:
                        break
                    chunks.append(part[i:k])
                    i = k + 1
                    k = k + 3
                chunk = part[i:j]
                if chunk:
                    chunks.append(chunk)
                else:
                    chunks[-1] += '-'
                # 빈 범위는 정규식에서 쓸 수 없으니 지운다.
                for k in range(len(chunks) - 1, 0, -1):
                    if chunks[k - 1][-1] > chunks[k][0]:
                        chunks[k - 1] = chunks[k - 1][:-1] + chunks[k][1:]
                        del chunks[k]
                stuff = '-'.join(s.replace('\\', r'\\').replace('-', r'\-') for s in chunks)
            stuff = re.sub(r'([&~|])', r'\\\1', stuff)
            i = j + 1
            if not stuff:
                out.append('(?!)')
            elif stuff == '!':
                out.append('.')
            else:
                if stuff[0] == '!':
                    stuff = '^' + stuff[1:]
                elif stuff[0] in ('^', '['):
                    stuff = '\\' + stuff
                out.append(f'[{stuff}]')
        else:
            out.append(re.escape(c))
    return ''.join(out)


def glob_regex(pattern):
    """glob.translate 와 같은 뜻의 번역(파이썬 3.10 이상, 구분자 '/' 기준).

    recursive=True, include_hidden=True일 때와 같다. 「**/」는 0개 이상의 경로 마디,
    끝이나 단독 「**」는 무엇이든, 「*」는 '/'를 넘지 않는 0자 이상, 「?」는 '/'가 아닌
    한 글자, 「[...]」는 문자 묶음이다. 끝까지 맞춘다(\\Z).
    """
    not_sep = '[^/]'
    one_last_segment = not_sep + '+'
    any_segments = '(?:.+/)?'
    results = []
    parts = pattern.split('/')
    last = len(parts) - 1
    for idx, part in enumerate(parts):
        if part == '*':
            results.append(one_last_segment + '/' if idx < last else one_last_segment)
        elif part == '**':
            if idx < last:
                if parts[idx + 1] != '**':
                    results.append(any_segments)
            else:
                results.append('.*')
        else:
            if part:
                results.append(_segment_regex(part))
            if idx < last:
                results.append('/')
    return '(?s:' + ''.join(results) + r')\Z'


def in_scope(path, pattern):
    if '/' not in pattern:
        pattern = '**/' + pattern
    return re.match(glob_regex(pattern), path) is not None


def test_weakening(diff):
    """시험 파일의 추가·삭제 줄에서 감소한 선언과 단언, 새 제한 표시를 센다."""
    counts = {
        'test': r'\b(?:test|it|describe)\s*(?:\.each\s*(?:\(|`)|\()|\bdef\s+test_\w+\s*\(',
        'expect': r'\bexpect\s*\(',
        'assert': r'\bassert\s+',
    }
    markers = {
        '.skip': r'(?<!unittest)(?<!pytest\.mark)\.skip\s*\(',
        '.only': r'\.only\s*\(', '.todo': r'\.todo\s*\(',
        'expect.soft': r'\bexpect\.soft\s*\(', 'pytest.mark.skip': r'\bpytest\.mark\.skip\b',
        'pytest.mark.xfail': r'\bpytest\.mark\.xfail\b', 'unittest.skip': r'\bunittest\.skip\b',
    }
    added, removed = [], []
    for line in diff.splitlines():
        if line.startswith(('+++', '---')):
            continue
        if line.startswith('+'):
            added.append(line[1:])
        elif line.startswith('-'):
            removed.append(line[1:])
    changes = []
    for name, pattern in counts.items():
        delta = sum(len(re.findall(pattern, line)) for line in added) - sum(
            len(re.findall(pattern, line)) for line in removed)
        if delta < 0:
            changes.append(f'{name} {delta}')
    for name, pattern in markers.items():
        count = sum(len(re.findall(pattern, line)) for line in added)
        if count:
            changes.append(f'{name} +{count}')
    return ', '.join(changes)

