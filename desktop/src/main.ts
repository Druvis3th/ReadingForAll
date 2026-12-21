import {createApp} from 'vue'
import {createPinia} from 'pinia'
import App from './App.vue'
import './reader.css'
import './style.css'
import {useStudy} from './study'
const root=createApp(App).use(createPinia())
root.config.errorHandler=(e)=>{console.error(e);useStudy().tip(e)}
window.addEventListener('unhandledrejection',e=>useStudy().tip(e.reason))
root.mount('#app')
