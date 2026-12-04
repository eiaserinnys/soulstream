# 문서 ablation 하니스

리포의 에이전트용 글이 과제 결과를 바꾸는지 블라인드로 잰다. 조건, 채점표, 누수 처리, 제거 규칙은 실행 전에 고정한 `prereg.json`이 정본이고, 과제는 `tasks/<id>/`에 있다. 파이썬 표준 라이브러리만 쓴다.

## 실행 순서

`--out`은 새 폴더여야 하고, 에이전트를 돌리는 명령은 조상 폴더에 `CLAUDE.md`나 `AGENTS.md`가 있으면 거부한다. 모델은 항상 인자로 준다. 판정 모델은 실행 모델과 다른 회사의 것을 쓴다.

```bash
cd <리포>
A=scripts/doc-ablation/ablate.py
python3 $A calibrate --task <과제> --eval-ref HEAD --out <폴더>        # 모델 없이 과제와 시험 확인
python3 $A smoke  --eval-ref HEAD --out <폴더> --model <실행 모델>     # 자격, 격리, 기록, 감사 확인
python3 $A matrix --eval-ref HEAD --out <결과> --model <실행 모델> --detach
python3 $A wait   --out <결과>                                          # 0 끝, 3 도는 중, 1 실패
python3 $A grade  --out <결과> --judge-model <판정 모델> --detach
python3 $A wait   --out <결과> --stage grade                            # 종료 코드는 위와 같다
python3 $A report --out <결과>                                          # scorecard.json, scorecard.md, prune-list.txt
```

한 복제만 돌릴 때는 `run`, 작업 공간만 만들 때는 `build`, 기록을 다시 감사할 때는 `audit --attempt <결과>/runs/<키>/attempt-1`을 쓴다. 자격 파일 위치는 `--credentials`, `--codex-auth`, 실행 파일은 `--agent-bin`, `--judge-bin`으로 바꾼다.

`matrix`와 `grade`는 길어서 `--detach`로 떼어 돌리고 `wait`로 기다린다. 로그와 PID는 결과 폴더에 남고, 병렬 수는 `--concurrency`로 정한다. `grade`를 다시 부르면 채점한 복제는 건너뛴다.

세션 샌드박스에서 `--detach`로 시작한 실행은 세션이 끝나면 함께 종료된다. 완료될 때까지 같은 세션에서 `wait`를 반복한다.

기존 실행 기록을 수정하지 않고 모든 시도를 다시 감사해 별도 폴더에 점수표를 쓰려면 `python3 $A report --out <결과> --reaudit --dest <보고 폴더>`를 쓴다.

## 자격

실행 에이전트의 격리 HOME에는 자격 파일을 복사하지도 링크하지도 않는다. `--credentials`로 준 `.credentials.json`이 든 폴더를 `CLAUDE_SECURESTORAGE_CONFIG_DIR`로 에이전트 실행 환경에만 넘겨, 토큰 갱신과 저장 잠금이 원본 자리에서 일어나게 한다. 판정 쪽은 격리한 `CODEX_HOME`에 `auth.json`을 링크한다.

`<결과>/private/key.json`은 블라인드 ID와 실행의 대응이다.

## 단위 시험

```bash
python3 -m unittest discover -s scripts/doc-ablation/tests -t scripts/doc-ablation -v
```
