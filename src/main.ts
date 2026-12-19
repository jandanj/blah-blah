import './styles.css';
import { createEngine } from './core/engine';
import { WebAudioPlatform } from './platform/web-audio';
import { mountApp } from './ui/app';

const platform = new WebAudioPlatform();
const engine = createEngine({ platform });

mountApp(engine);
