// The DOM-only build of the `danmaku` package ships no types of its own; it is the same class as the main entry.
declare module 'danmaku/dist/esm/danmaku.dom.js' {
  const Danmaku: typeof import('danmaku').default;
  export default Danmaku;
}
