'use strict';

function findDevice(homey, id) {
  const devices = homey.drivers.getDriver('radio').getDevices();
  if (!devices.length) throw new Error('No Noxon radio added yet');
  if (!id) return devices[0];
  const device = devices.find(d => String(d.getData().id) === String(id));
  if (!device) throw new Error('Radio not found');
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
