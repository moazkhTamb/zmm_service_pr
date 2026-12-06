sap.ui.define([
    "sap/ui/core/UIComponent",
    "sap/ui/Device",
    "./model/models",
    "./controller/ErrorHandler"
], function (UIComponent, Device, models, ErrorHandler) {
    "use strict";

    return UIComponent.extend("zmmaipr.Component", {

        metadata: {
            manifest: "json"
        },

        init: function () {
            // call the base component's init function
            UIComponent.prototype.init.apply(this, arguments);

            // device model - drives the phone / desktop switches in the views
            this.setModel(models.createDeviceModel(), "device");

            // client side application state of one request: form, file, items, totals
            this.setModel(models.createAppModel(), "app");

            // the request list, filled from AIPrSet by RequestList.controller
            this.setModel(models.createRequestsModel(), "requests");

            // one central place that turns OData failures into a business message
            this._oErrorHandler = new ErrorHandler(this);

            // list -> new request / review
            this.getRouter().initialize();
        },

        destroy: function () {
            if (this._oErrorHandler) {
                this._oErrorHandler.destroy();
            }
            UIComponent.prototype.destroy.apply(this, arguments);
        },

        /**
         * Compact on a desktop with a mouse, cozy on touch devices - the items table
         * holds seven input columns and needs the compact row height on a desktop.
         * @returns {string} css class, either 'sapUiSizeCompact' or 'sapUiSizeCozy' - or "" when the FLP has set one
         */
        getContentDensityClass: function () {
            if (this._sContentDensityClass === undefined) {
                // check whether FLP has already set the content density class; do nothing in this case
                if (document.body.classList.contains("sapUiSizeCozy") || document.body.classList.contains("sapUiSizeCompact")) {
                    this._sContentDensityClass = "";
                } else if (!Device.support.touch) {
                    this._sContentDensityClass = "sapUiSizeCompact";
                } else {
                    this._sContentDensityClass = "sapUiSizeCozy";
                }
            }
            return this._sContentDensityClass;
        }

    });
});
