'use strict';

// Web API used by the app settings page (settings/index.html)
module.exports = {
  async getStatus({ homey }) {
    return homey.drivers.getDriver('radio').getDevices().map(d => d.getSettingsInfo());
  },

  async getLog({ homey }) {
    const logger = homey.app.logger;
    return {
      text: await logger.read(),
      size: logger.size,
      maxSize: logger.maxSize,
      enabled: logger.enabled,
    };
  },

  async clearLog({ homey }) {
    await homey.app.logger.clear();
    homey.app.log('Log cleared from the settings page');
    return { ok: true };
  },
};
