import { Controller, HttpCode, Inject, Injectable, Logger, Param, Post, Req } from '@nestjs/common';
import { uuid } from '@abos/contracts';
import { readWebhookEvent, verifyWebhookSignature } from '@abos/payments';
import { Public, RateLimit } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { GatewayKeys, StoreScope, tenantGateway } from './common.js';
import { OrderPayments } from './payments.js';

/**
 * PayMongo's webhook, one address per shop (ADR-039). The signature must check out with that shop's
 * webhook secret, and even then the event only prompts a fresh read of the checkout with the shop's
 * own key: what is recorded is what PayMongo answers, never what the request claims.
 */
@Injectable()
export class PayMongoWebhookService {
  private readonly logger = new Logger('PayMongoWebhook');

  constructor(
    @Inject(StoreScope) private readonly scope: StoreScope,
    @Inject(GatewayKeys) private readonly keys: GatewayKeys,
    @Inject(OrderPayments) private readonly payments: OrderPayments,
  ) {}

  async receive(tenantId: string, req: AppRequest & { rawBody?: Buffer }): Promise<{ received: true }> {
    const g = await this.scope.anonymous((tx) => tenantGateway(tx, this.keys, tenantId));
    const raw = req.rawBody;
    const header = req.headers['paymongo-signature'];
    if (
      !g?.webhookSecret ||
      !raw ||
      !verifyWebhookSignature(Array.isArray(header) ? header[0] : header, raw, g.webhookSecret, g.live)
    )
      throw new AppError('forbidden', 'The webhook signature does not match.');
    let event: ReturnType<typeof readWebhookEvent>;
    try {
      event = readWebhookEvent(JSON.parse(raw.toString('utf8')));
    } catch {
      throw new AppError('validation_failed', 'Not a PayMongo event.');
    }
    if (!event.checkout) return { received: true };
    const state = await this.payments.read(g.secretKey, event.checkout.id);
    const outcome = await this.scope.anonymous((tx) => this.payments.record(tx, tenantId, state));
    if (outcome === 'refund_due')
      this.logger.warn(`Checkout ${state.id} was paid after its order closed; it is marked for refund.`);
    return { received: true };
  }
}

@Controller('webhooks/paymongo')
export class PayMongoWebhookController {
  constructor(@Inject(PayMongoWebhookService) private readonly svc: PayMongoWebhookService) {}

  @Public()
  @RateLimit({ name: 'paymongo-webhook', limit: 600, windowSeconds: 60, by: 'ip' })
  @Post(':tenantId')
  @HttpCode(200)
  receive(@Param('tenantId', new ZodPipe(uuid)) tenantId: string, @Req() req: AppRequest) {
    return this.svc.receive(tenantId, req as AppRequest & { rawBody?: Buffer });
  }
}
