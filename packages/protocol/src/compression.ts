export const deflate = (bytes: Uint8Array | Uint8Array[]) => pipe(bytes, new CompressionStream('deflate-raw'))
export const inflate = (bytes: Uint8Array) => pipe(bytes, new DecompressionStream('deflate-raw'))

async function pipe(bytes: Uint8Array | Uint8Array[], stream: CompressionStream | DecompressionStream) {
  const parts = Array.isArray(bytes) ? bytes : [bytes]
  let next = 0
  const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (next < parts.length) controller.enqueue(parts[next++] as Uint8Array<ArrayBuffer>)
      else controller.close()
    },
  })
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer())
}
