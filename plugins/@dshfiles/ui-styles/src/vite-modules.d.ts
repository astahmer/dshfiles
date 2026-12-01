declare module '*.webp?inline' {
  const url: string
  export default url
}

declare module '*?worker&inline' {
  const WorkerFactory: new (options?: { readonly name?: string }) => Worker
  export default WorkerFactory
}
