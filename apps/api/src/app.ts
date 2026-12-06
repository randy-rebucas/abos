import 'reflect-metadata';
import { type DynamicModule, type INestApplication, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, DiscoveryModule, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createDatabase } from '@abos/database';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import { AuditController, AuditService } from './audit/audit.js';
import { RolesController, RolesService } from './access/roles.js';
import { BillingController, BillingService } from './billing/entitlements.js';
import { CategoriesController, CategoriesService } from './catalog/categories.js';
import { AccountsController, AccountsService } from './crm/accounts.js';
import { CustomersController, CustomersService } from './crm/customers.js';
import { LoyaltyController, LoyaltyService } from './crm/loyalty.js';
import { PriceListsController, PriceListsService } from './crm/price-lists.js';
import { BooksController, BooksService } from './finance/books.js';
import { ExpensesController, ExpensesService } from './finance/expenses.js';
import { JournalsController, JournalsService } from './finance/journals.js';
import { PayablesController, PayablesService } from './finance/payables.js';
import { ReportsController, ReportsService } from './finance/reports.js';
import { ProductsController, ProductsService } from './catalog/products.js';
import { SpeciesController, SpeciesService } from './knowledge/species.js';
import { BatchesController, BatchesService } from './livestock/batches.js';
import { LivestockLedger } from './livestock/common.js';
import { ItemsController, ItemsService } from './livestock/items.js';
import { ListingsController, ListingsService } from './livestock/listings.js';
import { MortalityController, MortalityService } from './livestock/mortality.js';
import {
  TankTransfersController,
  TankTransfersService,
  WriteDownsController,
  WriteDownsService,
} from './livestock/moves.js';
import { LivestockSettingsController, LivestockSettingsService } from './livestock/settings.js';
import { TanksController, TanksService } from './tanks/tanks.js';
import { WaterController, WaterService } from './tanks/water.js';
import { DeviceAlertsController, DeviceAlertsService } from './iot/alerts.js';
import { DeviceControlController, DeviceControlService } from './iot/control.js';
import { DevicesController, DevicesService } from './iot/devices.js';
import { DeviceIngestController } from './iot/ingest.js';
import { MaintenanceController, MaintenanceService } from './tanks/maintenance.js';
import { WaterProfilesController, WaterProfilesService } from './knowledge/water-profiles.js';
import { PlatformWaterProfilesController, PlatformWaterProfilesService } from './platform/water-profiles.js';
import { ObservationsController, ObservationsService } from './aquatic-health/observations.js';
import { TreatmentsController, TreatmentsService } from './aquatic-health/treatments.js';
import { CareInsightsController, CareInsightsService } from './aquatic-health/insights.js';
import { FryLedger } from './breeding/common.js';
import { FryController, FryService } from './breeding/fry.js';
import { BroodstockService, PairsController, PairsService } from './breeding/pairs.js';
import { BreedingReportController, BreedingReportService } from './breeding/report.js';
import { PlatformKnowledgeController, PlatformKnowledgeService } from './platform/knowledge.js';
import { gatewayFromEnv, type ModelGateway } from '@abos/ai-sdk';
import { type PaymentGateway, PayMongoGateway } from '@abos/payments';
import { ProposalsController, ProposalsService } from './ai/proposals.js';
import { AI_GATEWAY, AiRunner } from './ai/runner.js';
import { AiUsageController, AiUsageService } from './ai/usage.js';
import { KnowledgeDocumentsController, KnowledgeDocumentsService } from './knowledge/documents.js';
import { CompatibilityController, CompatibilityService } from './livestock/compatibility.js';
import { IdentificationController, IdentificationService } from './livestock/identification.js';
import { AssistantsController, AssistantsService } from './assistants/assistants.js';
import { BusinessAssistantService } from './assistants/business.js';
import { ConsultantService } from './assistants/consultant.js';
import { LivestockPhotosController, LivestockPhotosService } from './livestock/photos.js';
import { PlatformAiController, PlatformAiService } from './platform/ai.js';
import { AdjustmentsController, AdjustmentsService } from './inventory/adjustments.js';
import { CountsController, CountsService } from './inventory/counts.js';
import { LedgerService } from './inventory/ledger.js';
import { StockController, StockService } from './inventory/stock.js';
import { TransfersController, TransfersService } from './inventory/transfers.js';
import { ImportsController, ImportsService } from './imports/imports.js';
import { SupplierInvoicesController, SupplierInvoicesService } from './procurement/invoices.js';
import { PurchaseOrdersController, PurchaseOrdersService } from './procurement/purchase-orders.js';
import { ReceiptsController, ReceiptsService } from './procurement/receipts.js';
import { PurchaseReturnsController, PurchaseReturnsService } from './procurement/returns.js';
import { ShipmentsController, ShipmentsService } from './procurement/shipments.js';
import { SuppliersController, SuppliersService } from './procurement/suppliers.js';
import { EJournalController, EJournalService } from './pos/ejournal.js';
import { ExceptionsController, ExceptionsService } from './pos/exceptions.js';
import { PaymentGatewayController, PaymentGatewayService } from './pos/gateway.js';
import { OfflineController, OfflineService } from './pos/offline.js';
import { PromotionsController, PromotionsService } from './pos/promotions.js';
import { ReadingsController, ReadingsService } from './pos/readings.js';
import { ReturnsController, ReturnsService } from './pos/returns.js';
import { SalesController, SalesService } from './pos/sales.js';
import { SessionsController, SessionsService } from './pos/sessions.js';
import { PosSettingsController, PosSettingsService } from './pos/settings.js';
import { TerminalsController, TerminalsService } from './pos/terminals.js';
import { StorageService } from './common/storage.js';
import { PlatformPlansController, PlatformPlansService } from './platform/platform-plans.js';
import { PlatformScope } from './platform/platform-scope.js';
import { PlatformTenantsController, PlatformTenantsService } from './platform/platform-tenants.js';
import { SupportAccessController, SupportAccessService } from './platform/support-access.js';
import {
  IMPORT_MAX_BYTES,
  IMPORT_TYPES,
  AI_PHOTO_MAX_BYTES,
  AI_PHOTO_TYPES,
  PRODUCT_IMAGE_TYPES,
  SHIPMENT_DOCUMENT_MAX_BYTES,
  SHIPMENT_DOCUMENT_TYPES,
} from '@abos/contracts';
import { ErrorFilter } from './common/error.filter.js';
import { IdempotencyInterceptor } from './common/idempotency.interceptor.js';
import { RateLimitGuard } from './common/rate-limit.guard.js';
import { TenantScope } from './common/tenant-scope.js';
import { CONFIG, DB, REDIS } from './common/tokens.js';
import type { AppConfig } from './config.js';
import { HealthController } from './health.js';
import { AuthController } from './identity/auth.controller.js';
import { AuthGuard } from './identity/auth.guard.js';
import { AuthService } from './identity/auth.service.js';
import { SetupController, SetupService } from './identity/setup.js';
import { JwtService } from './identity/jwt.service.js';
import { OpenApiController } from './openapi/openapi.controller.js';
import { LocationsController, LocationsService } from './tenancy/locations.js';
import { MembersController, MembersService } from './tenancy/members.js';
import { TenantsController, TenantsService } from './tenancy/tenants.js';
import { CustomerAquariumsController, CustomerAquariumsService } from './customer-app/aquariums.js';
import { CustomerAiRunner } from './customer-app/ai-runner.js';
import { CustomerCareController, CustomerCareService } from './customer-app/care.js';
import { CustomerScope } from './customer-app/common.js';
import {
  CustomerCompatibilityController,
  CustomerCompatibilityService,
} from './customer-app/compatibility.js';
import { CustomerHistoryController, CustomerHistoryService } from './customer-app/history.js';
import { CustomerIdentifyController, CustomerIdentifyService } from './customer-app/identify.js';
import {
  CustomerNotificationsController,
  CustomerNotificationsService,
} from './customer-app/notifications.js';
import { CustomerRemindersController, CustomerRemindersService } from './customer-app/reminders.js';
import { ShopCustomerAppController, ShopCustomerAppService } from './customer-app/shop.js';
import { CustomerServicesController, CustomerServicesService } from './customer-app/services.js';
import { CustomerShopsController, CustomerShopsService } from './customer-app/shops.js';
import { GatewayKeys, PAYMENT_GATEWAY, StoreScope } from './commerce/common.js';
import { OrdersController, OrdersService } from './commerce/orders.js';
import { OrderPayments } from './commerce/payments.js';
import { StorefrontSettingsController, StorefrontSettingsService } from './commerce/settings.js';
import { MyOrdersController, MyStoresController, StoreController, StoreService } from './commerce/store.js';
import { TillOrdersController, TillOrdersService } from './commerce/till.js';
import { PayMongoWebhookController, PayMongoWebhookService } from './commerce/webhooks.js';
import {
  BuyerInvitationsController,
  WholesaleBuyersController,
  WholesaleBuyersService,
} from './commerce/wholesale.js';
import { ServiceAquariumsController, ServiceAquariumsService } from './services/aquariums.js';
import { ServiceBillsController, ServiceBillsService } from './services/bills.js';
import { ServiceContractsController, ServiceContractsService } from './services/contracts.js';
import { ServiceJobsController, ServiceJobsService } from './services/jobs.js';
import { ServiceQuotationsController, ServiceQuotationsService } from './services/quotations.js';
import { ServiceRequestsController, ServiceRequestsService } from './services/requests.js';
import { ServiceWorkController, ServiceWorkService } from './services/work.js';

export const API_PREFIX = 'api/v1';

@Module({})
class AppModule {
  static register(
    config: AppConfig,
    deps: { db: unknown; redis: Redis; ai: ModelGateway; payments: PaymentGateway },
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [DiscoveryModule],
      controllers: [
        HealthController,
        OpenApiController,
        AuthController,
        SetupController,
        TenantsController,
        LocationsController,
        MembersController,
        RolesController,
        AuditController,
        BillingController,
        CategoriesController,
        ProductsController,
        StockController,
        AdjustmentsController,
        TransfersController,
        CountsController,
        SuppliersController,
        PurchaseOrdersController,
        ShipmentsController,
        ReceiptsController,
        SupplierInvoicesController,
        PurchaseReturnsController,
        ImportsController,
        CustomersController,
        LoyaltyController,
        AccountsController,
        PriceListsController,
        BooksController,
        JournalsController,
        ExpensesController,
        PayablesController,
        ReportsController,
        SpeciesController,
        TanksController,
        WaterController,
        DevicesController,
        DeviceIngestController,
        DeviceAlertsController,
        DeviceControlController,
        MaintenanceController,
        WaterProfilesController,
        ObservationsController,
        TreatmentsController,
        CareInsightsController,
        PairsController,
        FryController,
        BreedingReportController,
        LivestockSettingsController,
        ListingsController,
        BatchesController,
        ItemsController,
        MortalityController,
        TankTransfersController,
        WriteDownsController,
        PosSettingsController,
        OfflineController,
        ExceptionsController,
        EJournalController,
        TerminalsController,
        PromotionsController,
        SessionsController,
        SalesController,
        ReturnsController,
        ReadingsController,
        PaymentGatewayController,
        PlatformTenantsController,
        PlatformPlansController,
        SupportAccessController,
        PlatformKnowledgeController,
        PlatformWaterProfilesController,
        AiUsageController,
        ProposalsController,
        KnowledgeDocumentsController,
        CompatibilityController,
        IdentificationController,
        AssistantsController,
        LivestockPhotosController,
        PlatformAiController,
        CustomerAquariumsController,
        CustomerShopsController,
        CustomerRemindersController,
        CustomerNotificationsController,
        ShopCustomerAppController,
        CustomerHistoryController,
        CustomerIdentifyController,
        CustomerCareController,
        CustomerCompatibilityController,
        CustomerServicesController,
        ServiceAquariumsController,
        ServiceRequestsController,
        ServiceQuotationsController,
        ServiceJobsController,
        ServiceWorkController,
        ServiceContractsController,
        ServiceBillsController,
        StorefrontSettingsController,
        StoreController,
        MyOrdersController,
        MyStoresController,
        WholesaleBuyersController,
        BuyerInvitationsController,
        PayMongoWebhookController,
        OrdersController,
        TillOrdersController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DB, useValue: deps.db },
        { provide: REDIS, useValue: deps.redis },
        { provide: AI_GATEWAY, useValue: deps.ai },
        { provide: PAYMENT_GATEWAY, useValue: deps.payments },
        JwtService,
        AuthService,
        SetupService,
        TenantScope,
        TenantsService,
        LocationsService,
        MembersService,
        RolesService,
        AuditService,
        StorageService,
        BillingService,
        CategoriesService,
        ProductsService,
        LedgerService,
        StockService,
        AdjustmentsService,
        TransfersService,
        CountsService,
        SuppliersService,
        PurchaseOrdersService,
        ShipmentsService,
        ReceiptsService,
        SupplierInvoicesService,
        PurchaseReturnsService,
        CustomersService,
        LoyaltyService,
        AccountsService,
        PriceListsService,
        BooksService,
        JournalsService,
        ExpensesService,
        PayablesService,
        ReportsService,
        SpeciesService,
        TanksService,
        WaterService,
        DevicesService,
        DeviceAlertsService,
        DeviceControlService,
        MaintenanceService,
        WaterProfilesService,
        ObservationsService,
        TreatmentsService,
        CareInsightsService,
        FryLedger,
        PairsService,
        BroodstockService,
        FryService,
        BreedingReportService,
        LivestockLedger,
        LivestockSettingsService,
        ListingsService,
        BatchesService,
        ItemsService,
        MortalityService,
        TankTransfersService,
        WriteDownsService,
        ImportsService,
        PosSettingsService,
        TerminalsService,
        OfflineService,
        ExceptionsService,
        EJournalService,
        PromotionsService,
        SessionsService,
        SalesService,
        ReturnsService,
        ReadingsService,
        PaymentGatewayService,
        PlatformScope,
        PlatformTenantsService,
        PlatformPlansService,
        SupportAccessService,
        PlatformKnowledgeService,
        PlatformWaterProfilesService,
        AiRunner,
        AiUsageService,
        ProposalsService,
        KnowledgeDocumentsService,
        CompatibilityService,
        IdentificationService,
        AssistantsService,
        ConsultantService,
        BusinessAssistantService,
        LivestockPhotosService,
        PlatformAiService,
        CustomerScope,
        CustomerAquariumsService,
        CustomerShopsService,
        CustomerRemindersService,
        CustomerNotificationsService,
        ShopCustomerAppService,
        CustomerAiRunner,
        CustomerHistoryService,
        CustomerIdentifyService,
        CustomerCareService,
        CustomerCompatibilityService,
        CustomerServicesService,
        ServiceAquariumsService,
        ServiceRequestsService,
        ServiceQuotationsService,
        ServiceJobsService,
        ServiceWorkService,
        ServiceContractsService,
        ServiceBillsService,
        GatewayKeys,
        StoreScope,
        OrderPayments,
        StorefrontSettingsService,
        StoreService,
        WholesaleBuyersService,
        PayMongoWebhookService,
        OrdersService,
        TillOrdersService,
        // Order matters: authentication first, then rate limits (which key on the user).
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}

export interface RunningApp {
  app: INestApplication;
  close(): Promise<void>;
}

export async function createApp(
  config: AppConfig,
  /** aiGateway: tests pass providers that answer like the real APIs; otherwise keys from the config. */
  options: { logger?: boolean; aiGateway?: ModelGateway; payments?: PaymentGateway } = {},
): Promise<RunningApp> {
  const database = createDatabase(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false });
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register(config, {
      db: database.db,
      redis,
      ai: options.aiGateway ?? gatewayFromEnv(config),
      payments: options.payments ?? new PayMongoGateway(config.PAYMONGO_API_BASE),
    }),
    {
      logger: options.logger === false ? false : ['error', 'warn', 'log'],
      bodyParser: false,
      // PayMongo webhooks are verified against the exact bytes received.
      rawBody: true,
    },
  );
  app.useBodyParser('json', { limit: '1mb' });
  // Uploads send the file itself as the body (no multipart). Each route checks the type from the
  // bytes and its own size limit; this parser only caps the largest allowed file.
  app.useBodyParser('raw', {
    type: [...new Set([...PRODUCT_IMAGE_TYPES, ...SHIPMENT_DOCUMENT_TYPES, ...AI_PHOTO_TYPES])],
    limit: Math.max(SHIPMENT_DOCUMENT_MAX_BYTES, AI_PHOTO_MAX_BYTES),
  });
  app.useBodyParser('raw', { type: [...IMPORT_TYPES], limit: IMPORT_MAX_BYTES });
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: config.CORS_ORIGINS,
    credentials: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-Tenant-Id', 'X-Branch-Id', 'Idempotency-Key'],
    exposedHeaders: ['Retry-After', 'Idempotent-Replayed'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  await app.init();
  return {
    app,
    async close() {
      await app.close();
      await database.close();
      redis.disconnect();
    },
  };
}
