selector => {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const colors = new Map()
  function bluePixel(value) {
    if (!colors.has(value)) {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = value
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      colors.set(value, a > 8 && b > r + 25 && b > g + 12)
    }
    return colors.get(value)
  }
  const small = new Set(), blue = new Set(), rounded = new Set(), shadow = new Set()
  let minimum = Infinity
  for (const e of document.querySelector(selector).querySelectorAll('*')) {
    const rect = e.getBoundingClientRect()
    if (!rect.width || !rect.height || e.closest('#pages-review')) continue
    const s = getComputedStyle(e)
    if (s.visibility === 'hidden') continue
    const key = e.tagName + '.' + String(e.className).split(' ').slice(0, 2).join('.') + ' ' + (e.innerText || '').trim().slice(0, 18)
    const text = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) ||
      e.matches('textarea,select,input:not([type=checkbox],[type=radio],[type=range],[type=file])')
    if (text) {
      minimum = Math.min(minimum, parseFloat(s.fontSize))
      if (parseFloat(s.fontSize) < 13) small.add(key + ' ' + s.fontSize)
    }
    if (parseFloat(s.borderTopLeftRadius)) rounded.add(key)
    if (s.boxShadow !== 'none') shadow.add(key)
    if (e.closest('[data-state=draft],[data-item-display=reported]') || e.matches('.mcp-icon:not(:has(svg,img))')) continue
    const values = [s.backgroundColor, ...(s.backgroundImage.match(/(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*\)/g) || [])]
    if (text || e.matches('svg')) values.push(s.color)
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      if (parseFloat(s['border'+side+'Width'])) values.push(s['border'+side+'Color'])
    }
    if (e.matches('input:is([type=checkbox],[type=radio],[type=range])') && s.appearance !== 'none') {
      if (s.accentColor === 'auto') blue.add(key + ' accent=auto')
      else values.push(s.accentColor)
    }
    for (const value of values) if (bluePixel(value)) blue.add(key + ' ' + value)
  }
  return {small:[...small], blue:[...blue], rounded:[...rounded], shadow:[...shadow], minimum}
}
