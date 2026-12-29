import '../../client/globals.css'
import '../../client/v3/v3-visual-system.css'
import { getInitialTopMostItemIndex } from '@seosoyoung/soul-ui/components/chat/ChatView.reverse-helpers'
import React, { Profiler } from 'react'
import { createRoot } from 'react-dom/profiling'
import { Virtuoso } from 'react-virtuoso'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { ReadOnlyCardList } from '../../client/v3/ReadOnlyCardList'
import { ChatMessageItem } from '@seosoyoung/soul-ui/components/chat/ChatMessageItem'
import { useV3LiveDataPlane } from '../../client/v3/use-v3-live-data-plane'

const cards = Array.from({length:120}, (_, i) => ({
  id:String(i), title:'Task '+i, status:'running', assignee:'Alex', updatedAt:null
}))
function reply(i) {
  const examples = [
    'I checked the build, and all tests passed.',
    'Should I publish it now? Let me know!',
    'The **dashboard** is ready for review.',
    'Next steps:\n\n- Check the board\n- Open the chat',
    'See the [release notes](https://example.org/releases/' + i + ').',
    'Run `npm test` to check the change.',
    '확인을 마쳤습니다. 다음 작업을 진행할까요?',
    'Here is the result:\n\n```js\nconst count = ' + i + '\n```',
  ]
  return {id:String(i), role:'assistant', content:'Reply ' + i + ': ' + examples[i % examples.length]}
}
const history = Array.from({length:500}, (_, i) => reply(i))
const ids = []
function Stream() {
  useQuery({queryKey:["sessions","audit"], queryFn:async () => {
    await fetch("/api/sessions?audit=active")
    return {pages:[],pageParams:[]}
  }, staleTime:Infinity})
  useV3LiveDataPlane({sessionIds:ids, onConnectionError:console.error})
  return null
}
const client = new QueryClient()
const root = createRoot(document.getElementById('root'))
const samples = []
let step
function measure(id, phase, actualDuration) {
  samples.push({id, phase, step, actualDuration})
}
const frame = () => new Promise(requestAnimationFrame)
window.benchmark = async id => {
  const messages = [...history]
  samples.length = 0
  const frames = []
  let last = await frame()
  for (let i=0; i<300; i++) {
    step = i
    if (i && id !== 'board') messages.push(reply(messages.length))
    cards[0] = {...cards[0], title:'Update '+i}
    const before = samples.length
    root.render(<QueryClientProvider client={client}>
      <Stream/>
      <Profiler key={id} id={id} onRender={measure}>
        {id === 'board'
          ? <ReadOnlyCardList cards={[...cards]} total={cards.length} hasData/>
          : id === 'chat'
            ? <Virtuoso style={{height:600}} data={[...messages]}
                initialTopMostItemIndex={getInitialTopMostItemIndex(messages.length)}
                alignToBottom atBottomThreshold={48} increaseViewportBy={{top:800,bottom:400}}
                followOutput={() => 'auto'}
                itemContent={(_,msg) => <ChatMessageItem msg={msg}/>}/>
            : messages.map(msg => <ChatMessageItem key={msg.id} msg={msg}/>)}
      </Profiler>
    </QueryClientProvider>)
    do {
      const next = await frame()
      frames.push(next-last)
      last = next
    } while (samples.length === before)
    // Let Virtuoso measure and populate the initial viewport before appending.
    if (id === 'chat' && i === 0) {
      for (let j=0; j<12; j++) {
        const next = await frame()
        frames.push(next-last)
        last = next
      }
      if (!document.getElementById('root').textContent.includes('Reply 499:')) {
        throw Error('Initial viewport did not reach the latest reply')
      }
    }
  }
  if (id === 'chat' && !document.getElementById('root').textContent.includes('Reply ' + messages.at(-1).id + ':')) {
    throw Error('Chat failed to render the last streamed message')
  }
  const sorted = [...frames].sort((a,b) => a-b)
  return {samples, frames, p95:sorted[Math.ceil(sorted.length*0.95)-1],
    longFrames:frames.filter(ms => ms >= 25).length}
}
