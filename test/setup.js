import { register } from 'node:module';

register('./register-loader.js', import.meta.url);
