import {ApplicationConfig, importProvidersFrom, provideZoneChangeDetection} from '@angular/core';
import { provideRouter } from '@angular/router';

import { routes } from './app.routes';
import {provideHttpClient, withInterceptors} from "@angular/common/http";
import {SocketIoModule} from "ngx-socket-io";
import {apiTokenInterceptor} from "./services/api-token.interceptor";
import {getClientId} from "./services/client-id";

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection({ eventCoalescing: true }),
    provideRouter(routes),
    provideHttpClient(withInterceptors([apiTokenInterceptor])),
    importProvidersFrom(SocketIoModule.forRoot({
      url: '',
      options: {
        auth: {
          token: localStorage.getItem('SPOOTY_API_TOKEN') ?? '',
          clientId: getClientId(),
        },
      },
    }))
  ],
};
