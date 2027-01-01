'use strict';

function findDevice(homey, id) {
  const devices = homey.drivers.getDriver('radio').getDevices();
  if (!devices.length) throw new Error(homey.__('settings.radios_empty'));
  if (!id) return devices[0];
  const device = devices.find(d => String(d.getData().id) === String(id));
  if (!device) throw new Error(homey.__('error.unreachable'));
  return device;
}

module.exports = {
  async getState({ homey, query }) {
    return findDevice(homey, query.id).getWidgetState();
  },

  async getLists({ homey, query }) {
    return findDevice(homey, query.id).getWidgetLists();
  },

  async action({ homey, body }) {
    const { id, action, value } = body || {};
    await findDevice(homey, id).widgetAction(action, value);
    return { ok: true };
  },
};
