import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module.js';
import { CatalogCacheService } from './catalog-cache.service.js';
import { TemplateAssetsService } from './template-assets.service.js';
import { TemplatePagesService } from './template-pages.service.js';
import { TemplatesController } from './templates.controller.js';
import { TemplatesService } from './templates.service.js';

@Module({
  imports: [MediaModule],
  controllers: [TemplatesController],
  providers: [
    TemplatesService,
    TemplatePagesService,
    TemplateAssetsService,
    CatalogCacheService,
  ],
  exports: [
    TemplatesService,
    TemplatePagesService,
    TemplateAssetsService,
    CatalogCacheService,
  ],
})
export class TemplatesModule {}
