sap.ui.define([
    "sap/ui/base/Object",
    "sap/m/MessageBox",
    "../model/backend"
], function (UI5Object, MessageBox, backend) {
    "use strict";

    return UI5Object.extend("zmmaipr.controller.ErrorHandler", {

        /**
         * Single place that turns a failure of ZMM_AI_PR_SRV into a business message.
         * Uploads, AI extraction and creation report their own errors in place.
         * @class
         * @param {sap.ui.core.UIComponent} oComponent the app component
         * @public
         */
        constructor: function (oComponent) {
            UI5Object.prototype.constructor.apply(this, arguments);

            this._oComponent = oComponent;
            this._oResourceBundle = oComponent.getModel("i18n").getResourceBundle();
            this._oModel = oComponent.getModel();
            this._bMessageOpen = false;

            this._oModel.attachMetadataFailed(function (oEvent) {
                // while the supplier search is simulated the service is not needed at all
                if (backend.SUPPLIER_SET) {
                    this._showError(oEvent.getParameter("response"));
                }
            }, this);

            this._oModel.attachRequestFailed(function (oEvent) {
                var oResponse = oEvent.getParameter("response") || {};

                // the request list and the review read report their own failures -
                // a background refresh must never pop up a dialog
                if ((oEvent.getParameter("url") || "").indexOf("AIPrSet") !== -1) {
                    return;
                }

                // a supplier search replaced by a newer one is aborted on purpose
                if (oResponse.statusCode === 0 || oResponse.statusCode === "0" || oResponse.statusText === "abort") {
                    return;
                }
                this._showError(oResponse);
            }, this);
        },

        /**
         * Shows one message at a time.
         * @param {object} oResponse the failed response
         * @private
         */
        _showError: function (oResponse) {
            if (this._bMessageOpen) {
                return;
            }
            this._bMessageOpen = true;

            MessageBox.error(this._getBusinessMessage(oResponse || {}), {
                id: "serviceErrorMessageBox",
                details: (oResponse || {}).responseText,
                styleClass: this._oComponent.getContentDensityClass(),
                actions: [MessageBox.Action.CLOSE],
                onClose: function () {
                    this._bMessageOpen = false;
                }.bind(this)
            });
        },

        /**
         * Extracts message.value from the OData error payload, or falls back to a
         * generic business sentence when the service returned nothing readable.
         * @param {object} oResponse the failed response
         * @returns {string} the message to show
         * @private
         */
        _getBusinessMessage: function (oResponse) {
            var oError;

            try {
                oError = JSON.parse(oResponse.responseText).error;
                if (oError && oError.message && oError.message.value) {
                    return oError.message.value;
                }
            } catch (oParseError) {
                // not a JSON payload - fall through to the generic message
            }

            return this._oResourceBundle.getText("errorServiceUnavailable");
        }

    });
});
