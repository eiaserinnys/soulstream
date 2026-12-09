import fs from 'node:fs';
import path from 'node:path';

test('설명 편집 표면 inventory는 task 공통 경로와 runbook 제외 근거를 고정한다', () => {
  const files = sourceFiles(path.join(process.cwd(), 'src'));
  const tabletEditorMounts = files.filter((file) => (
    fs.readFileSync(file, 'utf8').includes('<TabletMarkdownEditor')
  )).map(repoRelative).sort();
  const folderWorkspaceMounts = files.filter((file) => (
    /<FolderWorkspace(?=[\s/>])/.test(fs.readFileSync(file, 'utf8'))
  )).map(repoRelative).sort();

  expect(tabletEditorMounts).toEqual([
    'src/components/planner/FolderWorkspace.tsx',
  ]);
  expect(folderWorkspaceMounts).toEqual([
    'src/component-review/ReviewFolderWorkspace.tsx',
    'src/component-review/ReviewIphoneDuo.tsx',
    'src/components/planner/FolderWorkspaceReadOverlay.tsx',
    'src/components/split/MainListPane.tsx',
    'src/navigation/TabNavigator.tsx',
  ]);

  const workspaceSource = fs.readFileSync(
    path.join(process.cwd(), 'src/components/planner/FolderWorkspace.tsx'), 'utf8',
  );
  const boardContainerSource = fs.readFileSync(
    path.join(process.cwd(), 'src/api/boardItemEndpoints.ts'), 'utf8',
  );
  const invalidationSource = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/planner-invalidation.ts'), 'utf8',
  );
  expect(workspaceSource).not.toContain('savingDescription');
  expect(boardContainerSource).not.toMatch(/kind:\s*'runbook'/);
  expect(invalidationSource).not.toContain("case 'runbook_updated':");
});

function sourceFiles(root: string): string[] {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(absolute);
    }
    return /\.tsx?$/.test(entry.name) ? [absolute] : [];
  });
}

function repoRelative(file: string): string {
  return path.relative(process.cwd(), file).split(path.sep).join('/');
}
