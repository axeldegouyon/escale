import { createServer, type AddressInfo, type Socket } from 'node:net';

/** An email as an SMTP server receives it. */
export interface ReceivedEmail {
  to: string[];
  /** Headers and body, with the soft line breaks removed. */
  raw: string;
}

/** Undoes the quoted-printable encoding, so that a test can look for words. */
function decode(raw: string): string {
  return raw
    .replaceAll(/=\r?\n/g, '')
    .replaceAll(/(?:=[0-9A-F]{2})+/g, (bytes) =>
      Buffer.from(bytes.replaceAll('=', ''), 'hex').toString('utf8'),
    );
}

/** The smallest SMTP server that nodemailer accepts. */
export class FakeSmtp {
  readonly emails: ReceivedEmail[] = [];
  /** Answers every email with a failure while it is true. */
  failing = false;
  port = 0;
  readonly #server = createServer((socket) => this.#serve(socket));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve));
    this.port = (this.#server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #serve(socket: Socket): void {
    let buffer = '';
    let inData = false;
    let to: string[] = [];
    const say = (line: string): void => void socket.write(`${line}\r\n`);
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          if (this.failing) {
            say('451 try again');
          } else {
            this.emails.push({ to, raw: decode(part) });
            say('250 queued');
          }
          to = [];
          continue;
        }
        const command = part.slice(0, 4).toUpperCase();
        if (command === 'RCPT') to.push(/<(.*?)>/.exec(part)?.[1] ?? '');
        if (command === 'DATA') {
          inData = true;
          say('354 go on');
        } else if (command === 'QUIT') {
          say('221 bye');
          socket.end();
        } else say('250 ok');
      }
    });
    say('220 fake');
  }
}
