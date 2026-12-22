import { Global, Module } from '@nestjs/common';
import { StorageService } from './storage.service';
import { UploadsService } from './uploads.service';

@Global()
@Module({
  providers: [StorageService, UploadsService],
  exports: [StorageService, UploadsService],
})
export class StorageModule {}
