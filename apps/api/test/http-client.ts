import { IncomingMessage, ServerResponse } from 'http';
import { Duplex } from 'stream';
import { INestApplication } from '@nestjs/common';

class MockSocket extends Duplex {
  public remoteAddress = '127.0.0.1';
  public encrypted = false;
  public chunks: Buffer[] = [];

  _read() {
    // no-op
  }

  _write(chunk: Buffer | string, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
    callback();
  }
}

export interface TestHttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  text: string;
}

export async function injectRequest(
  app: INestApplication,
  options: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
  },
): Promise<TestHttpResponse> {
  const expressApp = app.getHttpAdapter().getInstance();

  const rawBody = options.body !== undefined ? Buffer.from(JSON.stringify(options.body), 'utf8') : null;
  const socket = new MockSocket();
  const req = new IncomingMessage(socket as any);
  req.method = options.method;
  req.url = options.url;
  req.headers = {
    host: 'localhost',
    accept: 'application/json',
  };

  if (rawBody) {
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(rawBody.length);
  }
  if (options.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      req.headers[k.toLowerCase()] = v;
    }
  }

  const res = new ServerResponse(req);
  res.assignSocket(socket as any);

  const responseChunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  (res as any).write = (chunk: any, encoding?: any, cb?: any) => {
    if (chunk) {
      responseChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), (typeof encoding === 'string' ? encoding : 'utf8') as BufferEncoding));
    }
    return origWrite(chunk, encoding, cb);
  };

  const done = new Promise<TestHttpResponse>((resolve, reject) => {
    res.on('error', reject);
    (res as any).end = (chunk?: any, encoding?: any, cb?: any) => {
      if (chunk && typeof chunk !== 'function') {
        responseChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), (typeof encoding === 'string' ? encoding : 'utf8') as BufferEncoding));
      }
      const result = origEnd(chunk, encoding, cb);
      const rawHeaders = res.getHeaders();
      const headers: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        headers[k.toLowerCase()] = Array.isArray(v)
          ? v.map(String)
          : v !== undefined
            ? String(v)
            : undefined;
      }
      const text = Buffer.concat(responseChunks).toString('utf8');
      let parsed: any = text;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // non-JSON response
      }
      resolve({
        status: res.statusCode,
        headers,
        body: parsed,
        text,
      });
      return result;
    };
  });

  expressApp(req, res);

  if (rawBody) {
    req.push(rawBody);
  }
  req.push(null);

  return done;
}
