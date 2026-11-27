'use strict';

const Homey = require('homey');
const Logger = require('./lib/Logger');

class NoxonApp extends Homey.App {

  async onInit() {
    // keep a copy of everything the app logs (this.log / this.error of app, driver and devices)
    this.logger = new Logger(this.homey);
    this.logger.capture();

    const widget = this.homey.dashboards.getWidget('noxon');
    widget.registerSettingAutocompleteListener('radio', async query => {
      const q = String(query || '').toLowerCase();
      return this.homey.drivers.getDriver('radio').getDevices()
        .filter(d => d.getName().toLowerCase().includes(q))
        .map(d => ({ name: d.getName(), description: d.getSetting('ip'), id: String(d.getData().id) }));
    });
    this.log('Noxon app started');
  }

}

module.exports = NoxonApp;
