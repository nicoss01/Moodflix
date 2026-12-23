type CardPosition = {shelf:string; card:string; index:number; left:number; top:number}

// Keep the bookmark on its history entry, including across a catalogue refresh.
export function trackCardPosition() {
  let pending = history.state?.moodflixCard as CardPosition | undefined
  const cancel = () => {pending = undefined; observer.disconnect()}
  const remember = (event:Event) => {
    cancel()
    if (event instanceof KeyboardEvent && !['Enter',' ','Escape','Backspace'].includes(event.key)) return
    const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-card]') : null
    const shelf = card?.closest<HTMLElement>('[data-shelf]')
    if (!card || !shelf) return
    const position: CardPosition = {
      shelf:shelf.dataset.shelf!, card:card.dataset.card!,
      index:[...shelf.querySelectorAll('[data-card]')].indexOf(card),
      left:shelf.scrollLeft, top:window.scrollY,
    }
    history.replaceState({...history.state,moodflixCard:position},'')
  }
  const restore = () => {
    if (!pending) return
    const shelf = document.querySelector<HTMLElement>('[data-shelf="'+CSS.escape(pending.shelf)+'"]')
    if (!shelf) return
    const cards = [...shelf.querySelectorAll<HTMLElement>('[data-card]')]
    const exact = cards.find(card => card.dataset.card === pending!.card)
    if (!exact && shelf.dataset.paging === 'true' && pending.index >= cards.length) return
    const card = exact || cards[Math.min(pending.index,cards.length-1)]
    if (!card) return
    const position = pending
    cancel()
    shelf.scrollLeft = position.left
    window.scrollTo(0,position.top)
    card.focus({preventScroll:true})
    card.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  const observer = new MutationObserver(restore)
  if (pending) observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-paging']})
  const frame = requestAnimationFrame(restore)
  document.addEventListener('keydown',remember,true)
  document.addEventListener('pointerdown',remember,true)
  document.addEventListener('click',remember,true)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    document.removeEventListener('keydown',remember,true)
    document.removeEventListener('pointerdown',remember,true)
    document.removeEventListener('click',remember,true)
  }
}
