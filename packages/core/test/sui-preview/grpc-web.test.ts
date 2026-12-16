// gRPC-web for the Sui test run: the request frame, what the transport sends (and doesn't: credentials, referrer,
// cache, redirects, any header but two), and the strict answer reader (frames, trailers, trailers-only, sizes).
import { describe, expect, it } from 'vitest';
import { AnswerTooLarge } from '../../src/evm-preview/parse.ts';
import { GRPC, GrpcStatusError, GrpcWebError, SUI_MAX_ANSWER_BYTES, grpcWebFrame, grpcWebTransport, readGrpcWebAnswer } from '../../src/sui-preview/grpc-web.ts';

const text = (s: string) => new TextEncoder().encode(s);
const frame = (flag: number, payload: Uint8Array) => Uint8Array.from([flag, (payload.length >>> 24) & 0xff, (payload.length >>> 16) & 0xff, (payload.length >>> 8) & 0xff, payload.length & 0xff, ...payload]);
const trailer = (status: number | string, message?: string) => frame(0x80, text(`grpc-status: ${status}\r\n${message === undefined ? '' : `grpc-message: ${message}\r\n`}`));
const ok = (msg: Uint8Array) => Uint8Array.from([...frame(0, msg), ...trailer(0)]);

describe('the request frame', () => {
  it('is 0x00, the length big-endian, then the message (an empty message too)', () => {
    expect([...grpcWebFrame(Uint8Array.from([7, 8, 9]))]).toEqual([0, 0, 0, 0, 3, 7, 8, 9]);
    expect([...grpcWebFrame(new Uint8Array(0))]).toEqual([0, 0, 0, 0, 0]);
    expect([...grpcWebFrame(new Uint8Array(300)).subarray(0, 5)]).toEqual([0, 0, 0, 1, 44]);
  });
});

describe('the answer reader', () => {
  it('one data frame and an OK trailer: the message', () => {
    expect([...readGrpcWebAnswer(ok(Uint8Array.from([1, 2])), null, null)]).toEqual([1, 2]);
    expect([...readGrpcWebAnswer(ok(new Uint8Array(0)), null, null)]).toEqual([]);
    // The trailer's keys in any case, with LF or CRLF line ends.
    expect([...readGrpcWebAnswer(Uint8Array.from([...frame(0, Uint8Array.of(5)), ...frame(0x80, text('Grpc-Status: 0\n'))]), null, null)]).toEqual([5]);
  });

  it('a status other than OK is GrpcStatusError, with its code and message (percent-decoded)', () => {
    const e = (() => {
      try {
        readGrpcWebAnswer(trailer(3, 'Object%20version%20unavailable'), null, null);
      } catch (x) {
        return x;
      }
      return null;
    })();
    expect(e).toBeInstanceOf(GrpcStatusError);
    expect((e as GrpcStatusError).code).toBe(GRPC.INVALID_ARGUMENT);
    expect((e as GrpcStatusError).detail).toBe('Object version unavailable');
    expect(() => readGrpcWebAnswer(trailer(8, '%E0%A4%A'), null, null)).toThrow(GrpcStatusError);
  });

  it('trailers-only: the status in the HTTP headers, with no body', () => {
    expect(() => readGrpcWebAnswer(new Uint8Array(0), '8', 'limit')).toThrow(/gRPC status 8: limit/u);
    expect(() => readGrpcWebAnswer(new Uint8Array(0), '0', null)).toThrow(/status OK without a message/u);
    // An early non-OK status in the headers wins over any body.
    expect(() => readGrpcWebAnswer(ok(Uint8Array.of(1)), '14', null)).toThrow(GrpcStatusError);
    // An OK header status and a body: the body's own trailer decides.
    expect(() => readGrpcWebAnswer(Uint8Array.from([...frame(0, Uint8Array.of(1)), ...trailer(12)]), '0', null)).toThrow(/gRPC status 12/u);
  });

  it.each([
    ['no status at all', frame(0, Uint8Array.of(1))],
    ['two data frames', Uint8Array.from([...frame(0, Uint8Array.of(1)), ...frame(0, Uint8Array.of(2)), ...trailer(0)])],
    ['bytes after the trailer', Uint8Array.from([...ok(Uint8Array.of(1)), 0])],
    ['a compressed frame', Uint8Array.from([...frame(1, Uint8Array.of(1)), ...trailer(0)])],
    ['an unknown flag', Uint8Array.from([...frame(0x40, Uint8Array.of(1)), ...trailer(0)])],
    ['a frame head cut short', Uint8Array.of(0, 0, 0)],
    ['a frame that runs past the end', Uint8Array.of(0, 0, 0, 0, 9, 1)],
    ['a trailer without grpc-status', frame(0x80, text('grpc-message: x\r\n'))],
    ['a trailer status that is not a code', trailer('17')],
    ['a trailer status that is text', trailer('ok')],
    ['a trailer line that is not a header', frame(0x80, text('grpc-status 0\r\n'))],
    ['a trailer naming the status twice', frame(0x80, text('grpc-status: 0\r\ngrpc-status: 0\r\n'))],
    ['a trailer that is not text', frame(0x80, Uint8Array.of(0xff))],
    ['status OK and no message', trailer(0)],
  ])('%s is GrpcWebError (malformed)', (_name, body) => {
    expect(() => readGrpcWebAnswer(body, null, null)).toThrow(GrpcWebError);
  });

  it('a header status that is not a code is malformed', () => {
    expect(() => readGrpcWebAnswer(ok(Uint8Array.of(1)), 'x', null)).toThrow(GrpcWebError);
  });
});

describe('the transport', () => {
  const answer = (body: Uint8Array<ArrayBuffer> | null, init: ResponseInit = {}) => new Response(body, { status: 200, headers: { 'content-type': 'application/grpc-web+proto' }, ...init });
  const record = (res: () => Response) => {
    const seen: { url: string; init: RequestInit }[] = [];
    const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(url), init: init ?? {} });
      return res();
    }) as typeof fetch;
    return { seen, f };
  };
  const live = () => new AbortController().signal;

  it('POSTs one frame to origin/method with two headers only, no credentials, referrer, cache or redirects', async () => {
    const { seen, f } = record(() => answer(ok(Uint8Array.of(42))));
    const t = grpcWebTransport('https://fullnode.testnet.sui.example', f);
    expect(t.name).toBe('https://fullnode.testnet.sui.example');
    expect([...(await t.unary('sui.rpc.v2.LedgerService/GetServiceInfo', new Uint8Array(0), live()))]).toEqual([42]);
    expect(seen).toHaveLength(1);
    const { url, init } = seen[0]!;
    expect(url).toBe('https://fullnode.testnet.sui.example/sui.rpc.v2.LedgerService/GetServiceInfo');
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', mode: 'cors' });
    expect(init.headers).toEqual({ 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' });
    expect([...(init.body as Uint8Array)]).toEqual([0, 0, 0, 0, 0]);
  });

  it('accepts both binary content types; refuses any other, and an HTTP error, without reading the body', async () => {
    for (const type of ['application/grpc-web', 'application/grpc-web+proto', 'Application/GRPC-Web+proto; charset=x']) {
      const { f } = record(() => answer(ok(Uint8Array.of(1)), { headers: { 'content-type': type } }));
      await expect(grpcWebTransport('https://a.example', f).unary('a.B/C', new Uint8Array(0), live())).resolves.toBeInstanceOf(Uint8Array);
    }
    for (const type of ['application/grpc-web-text', 'application/json', '']) {
      const { f } = record(() => answer(ok(Uint8Array.of(1)), { headers: type ? { 'content-type': type } : {} }));
      await expect(grpcWebTransport('https://a.example', f).unary('a.B/C', new Uint8Array(0), live())).rejects.toThrow(GrpcWebError);
    }
    const { f } = record(() => new Response('slow down', { status: 429 }));
    await expect(grpcWebTransport('https://a.example', f).unary('a.B/C', new Uint8Array(0), live())).rejects.toThrow('HTTP 429');
  });

  it('reads the status from the headers on a trailers-only answer', async () => {
    const { f } = record(() => answer(null, { headers: { 'content-type': 'application/grpc-web+proto', 'grpc-status': '3', 'grpc-message': 'bad' } }));
    await expect(grpcWebTransport('https://a.example', f).unary('a.B/C', new Uint8Array(0), live())).rejects.toThrow(/gRPC status 3: bad/u);
  });

  it('refuses an answer past its cap, stated or not', async () => {
    const big = new Uint8Array(SUI_MAX_ANSWER_BYTES + 1);
    const stated = record(() => answer(big, { headers: { 'content-type': 'application/grpc-web+proto', 'content-length': String(big.length) } }));
    await expect(grpcWebTransport('https://a.example', stated.f).unary('a.B/C', new Uint8Array(0), live())).rejects.toBeInstanceOf(AnswerTooLarge);
    const streamed = record(() => answer(big));
    await expect(grpcWebTransport('https://a.example', streamed.f).unary('a.B/C', new Uint8Array(0), live())).rejects.toBeInstanceOf(AnswerTooLarge);
    const small = record(() => answer(ok(Uint8Array.of(1, 2, 3))));
    await expect(grpcWebTransport('https://a.example', small.f, 10).unary('a.B/C', new Uint8Array(0), live())).rejects.toBeInstanceOf(AnswerTooLarge);
  });

  it('takes only an https origin (http on the loopback), and only a method name', async () => {
    for (const bad of ['http://a.example', 'https://u:p@a.example', 'https://a.example/v1', 'https://a.example/?k=1', 'https://a.example/#x', 'not a url']) expect(() => grpcWebTransport(bad), bad).toThrow(TypeError);
    expect(grpcWebTransport('http://127.0.0.1:9000').name).toBe('http://127.0.0.1:9000');
    expect(grpcWebTransport('https://a.example/').name).toBe('https://a.example');
    const { f, seen } = record(() => answer(ok(Uint8Array.of(1))));
    await expect(grpcWebTransport('https://a.example', f).unary('../x', new Uint8Array(0), live())).rejects.toThrow(TypeError);
    expect(seen).toHaveLength(0);
  });
});
