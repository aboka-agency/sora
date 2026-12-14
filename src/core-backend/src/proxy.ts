import { createProxyMiddleware } from 'http-proxy-middleware';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { Server, IncomingMessage } from 'node:http';
import { ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import passport from 'passport';

export interface VSCodeProxy {
    middleware: RequestHandler;
    attachUpgradeHandler(server: Server, sessionMiddleware: RequestHandler): void;
}

const silentLogger = {
    info: () => {},
    warn: () => {},
    error: () => {},
};

function runMiddleware(
    req: IncomingMessage,
    res: ServerResponse,
    middleware: RequestHandler,
): Promise<void> {
    return new Promise((resolve, reject) => {
        middleware(req as unknown as Request, res as unknown as Response, (err?: unknown) => {
            if (err) {
                reject(err instanceof Error ? err : new Error(String(err)));
                return;
            }
            resolve();
        });
    });
}

export function createVSCodeProxy(target: string): VSCodeProxy {
    const proxy = createProxyMiddleware({
        target,
        changeOrigin: true,
        ws: true,
        pathRewrite: { '^/coder/?': '/' },
        logger: silentLogger,
    });

    const middleware = (req: Request, res: Response, next: NextFunction) => {
        if (!req.isAuthenticated || !req.isAuthenticated()) {
            res.status(401).json({ ok: false, error: 'Unauthorized' });
            return;
        }
        proxy(req, res, next);
    };

    const attachUpgradeHandler = (server: Server, sessionMiddleware: RequestHandler) => {
        server.on('upgrade', async (req: IncomingMessage, socket: Socket, head: Buffer) => {
            if (!req.url?.startsWith('/coder')) {
                return;
            }

            try {
                const res = new ServerResponse(req);
                await runMiddleware(req, res, sessionMiddleware);
                await runMiddleware(req, res, passport.initialize() as RequestHandler);
                await runMiddleware(req, res, passport.session() as RequestHandler);

                const authenticatedReq = req as unknown as Request;
                if (!authenticatedReq.isAuthenticated || !authenticatedReq.isAuthenticated()) {
                    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
                    return;
                }

                proxy.upgrade(req, socket, head);
            } catch {
                socket.destroy();
            }
        });
    };

    return { middleware, attachUpgradeHandler };
}
