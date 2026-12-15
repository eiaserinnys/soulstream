import { memo } from "react";
import { Markdown as WordsMarkdown, type Components } from "@pierre/words/react";
import { cn } from "../../lib/cn";
import {
  markdownBlockAttribute,
  markdownBlockquoteCopyClass,
  markdownBlockquoteFrameClass,
  markdownBodyClass,
  markdownCheckboxClass,
  markdownCodeBlockClass,
  markdownDeletedClass,
  markdownEmphasisClass,
  markdownH1Class,
  markdownH2Class,
  markdownH3Class,
  markdownH4Class,
  markdownInlineCodeClass,
  markdownListItemClass,
  markdownManuscriptBodyClass,
  markdownOrderedListClass,
  markdownParagraphClass,
  markdownPlainBodyClass,
  markdownRuleClass,
  markdownStrongClass,
  markdownTableClass,
  markdownTableCellClass,
  markdownTableFocusClass,
  markdownTableHeaderCellClass,
  markdownTableWrapperClass,
  markdownTaskListItemClass,
  markdownUnorderedListClass,
  defaultAnchorClass,
} from "../markdown-classes";
import { applyStreamingHardBreaks } from "./streaming-markdown-breaks";

function addAttributes(html: string, attributes: string): string {
  return html.replace(/^<([a-z][a-z0-9-]*)/, `<$1 ${attributes}`);
}

function block(html: string, className?: string): string {
  const attributes = className === undefined
    ? markdownBlockAttribute
    : `class="${className}" ${markdownBlockAttribute}`;
  return addAttributes(html, attributes);
}

// 완료 렌더(markdown-components.tsx의 기본 components, compact 아님, bounded, linkTone default)와
// 같은 클래스를 words의 HTML 문자열 훅으로 주입한다. words는 React 자식을 받지 않는다.
const streamingComponents: Components = {
  p: (html) => block(html, markdownParagraphClass),
  h1: (html) => block(html, markdownH1Class),
  h2: (html) => block(html, markdownH2Class),
  h3: (html) => block(html, markdownH3Class),
  h4: (html) => block(html, markdownH4Class),
  h5: (html) => block(html),
  h6: (html) => block(html),
  ul: (html) => block(html, markdownUnorderedListClass),
  ol: (html) => block(html, markdownOrderedListClass),
  li: (html) => addAttributes(html, `class="${html.includes("<input ") ? markdownTaskListItemClass : markdownListItemClass}"`),
  input: (html) => addAttributes(html, `class="${markdownCheckboxClass}"`),
  pre: (html) => {
    // words의 코드 블록 틀(머리줄 없는 pre)을 완료 렌더의 pre 클래스로 다시 세운다.
    const body = html.replace(/^<pre[^>]*>/, "").replace(/<\/pre>$/, "");
    return `<pre class="${markdownCodeBlockClass}" data-slot="codeblock-copy-content">${body}</pre>`;
  },
  inlineCode: (html) => addAttributes(html, `class="${markdownInlineCodeClass}"`),
  strong: (html) => addAttributes(html, `class="${markdownStrongClass}"`),
  em: (html) => addAttributes(html, `class="${markdownEmphasisClass}"`),
  del: (html) => addAttributes(html, `class="${markdownDeletedClass}"`),
  a: (html) => addAttributes(html, `class="${defaultAnchorClass}" target="_blank" rel="noopener noreferrer"`),
  // 스트리밍 중에는 이미지를 그리지 않는다. 완료되면 MarkdownContent가 지금처럼 그린다.
  img: () => "",
  hr: (html) => block(html, markdownRuleClass),
  blockquote: (html) => {
    // 완료 렌더의 인용문과 같은 틀(상대 상자, 복사 단추 자리 pr-9, 똑같은 클래스)로 그린다.
    const quote = addAttributes(
      html,
      `data-slot="blockquote-copy-content" data-markdown-blockquote="true" class="${markdownBlockquoteCopyClass}"`,
    );
    return `<div class="${markdownBlockquoteFrameClass}" ${markdownBlockAttribute}>${quote}</div>`;
  },
  table: (html) => {
    const table = addAttributes(html, `class="${markdownTableClass}"`);
    return `<div class="${markdownTableWrapperClass} ${markdownTableFocusClass}" ${markdownBlockAttribute}>${table}</div>`;
  },
  th: (html) => addAttributes(html, `class="${markdownTableHeaderCellClass}"`),
  td: (html) => addAttributes(html, `class="${markdownTableCellClass}"`),
};

export const StreamingMarkdown = memo(function StreamingMarkdown({
  content,
  manuscript = false,
}: {
  content: string;
  manuscript?: boolean;
}) {
  return (
    <div
      data-slot="chat-body"
      className={cn(markdownBodyClass, manuscript ? markdownManuscriptBodyClass : markdownPlainBodyClass)}
    >
      <WordsMarkdown
        mode="streaming"
        isAnimating
        controls={false}
        lineNumbers={false}
        caret="block"
        components={streamingComponents}
      >
        {applyStreamingHardBreaks(content)}
      </WordsMarkdown>
    </div>
  );
});
