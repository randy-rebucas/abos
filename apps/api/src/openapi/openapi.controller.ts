import { Controller, Get } from '@nestjs/common';
import { Public } from '../common/decorators.js';
import { buildOpenApiDocument } from './document.js';

@Controller()
export class OpenApiController {
  private readonly doc = buildOpenApiDocument();

  @Public()
  @Get('openapi.json')
  document() {
    return this.doc;
  }
}
