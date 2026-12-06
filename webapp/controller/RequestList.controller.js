sap.ui.define([
    "./BaseController",
    "sap/m/MessageBox",
    "sap/ui/model/Filter",
    "sap/ui/model/FilterOperator",
    "sap/base/strings/formatMessage",
    // loaded for the view - it binds dates and times with these types
    "sap/ui/model/type/Date",
    "sap/ui/model/type/Time",
    "../model/formatter",
    "../model/backend",
    "../model/integration"
], function (BaseController, MessageBox, Filter, FilterOperator, formatMessage, DateType, TimeType,
    formatter, backend, integration) {
    "use strict";

    var POLL_INTERVAL_MS = 10000;
    var MAX_REQUESTS = 100;
    // AI still working on the quotation
    var STATUS_PENDING = "W";

    /**
     * AIPrSet.Guid is Edm.Binary (RAW16): the service sends it base64 encoded, but a
     * key in the URL must be hex - AIPrSet(binary'<hex>') - and base64 ("+", "/",
     * "=") is not safe in the route hash either.
     * @param {string} sGuid the Guid as delivered (base64, or already hex in the mock)
     * @returns {string} 32 upper case hex digits
     */
    function guidToHex(sGuid) {
        var sBytes;
        var sHex = "";

        if (/^[0-9A-Fa-f]{32}$/.test(sGuid || "")) {
            return sGuid.toUpperCase();
        }
        sBytes = window.atob(sGuid || "");
        for (var i = 0; i < sBytes.length; i++) {
            sHex += ("0" + sBytes.charCodeAt(i).toString(16)).slice(-2);
        }
        return sHex.toUpperCase();
    }

    return BaseController.extend("zmmaipr.controller.RequestList", {

        formatter: formatter,

        formatMessage: formatMessage,

        onInit: function () {
            this.getView().addStyleClass(this.getOwnerComponent().getContentDensityClass());

            // the list is "active" while its route is shown - polling only runs then
            this._bActive = false;
            // one AIPrSet read at a time
            this._bLoading = false;
            this._iPollTimer = null;

            this.getRouter().attachRouteMatched(this._onRouteMatched, this);
        },

        onExit: function () {
            this._bActive = false;
            clearTimeout(this._iPollTimer);
            this.getRouter().detachRouteMatched(this._onRouteMatched, this);
        },

        /**
         * Entering the list reads AIPrSet right away (also after an upload, which
         * restarts the polling); leaving it stops the polling.
         * @param {sap.ui.base.Event} oEvent the routeMatched event
         * @private
         */
        _onRouteMatched: function (oEvent) {
            this._bActive = oEvent.getParameter("name") === "list";

            if (this._bActive) {
                this._load(false);
            } else {
                clearTimeout(this._iPollTimer);
            }
        },

        /* =========================================================== */
        /* Event handlers                                              */
        /* =========================================================== */

        onNewRequest: function () {
            this.getRouter().navTo("newRequest");
        },

        onRefresh: function () {
            this._load(false);
        },

        onFilterSelect: function () {
            var sKey = this.getModel("requests").getProperty("/filter");

            this.byId("requestsTable").getBinding("items").filter(
                sKey === "all" ? [] : [new Filter("Status", FilterOperator.EQ, sKey)]
            );
        },

        /**
         * The status chips shown on phones instead of the tab bar - same filter.
         * @param {sap.ui.base.Event} oEvent the press event
         */
        onChipPress: function (oEvent) {
            this.getModel("requests").setProperty("/filter", oEvent.getSource().data("filter"));
            this.onFilterSelect();
        },

        onReview: function (oEvent) {
            var oRow = oEvent.getSource().getBindingContext("requests").getObject();

            this.getRouter().navTo("review", {
                guid: oRow.GuidHex
            });
        },

        onShowError: function (oEvent) {
            var oRow = oEvent.getSource().getBindingContext("requests").getObject();

            MessageBox.error(oRow.Message || this.getText("requestErrorGeneric"), {
                title: oRow.Filename,
                styleClass: this.getOwnerComponent().getContentDensityClass()
            });
        },

        /* =========================================================== */
        /* Reading and polling                                         */
        /* =========================================================== */

        /**
         * Reads AIPrSet into the "requests" model. Only this entity set is read -
         * the OData model itself is never refreshed.
         * @param {boolean} bBackground a polling read - no busy indicator
         * @private
         */
        _load: function (bBackground) {
            var that = this;
            var oRequests = this.getModel("requests");

            // never two reads at the same time; the running one schedules the next
            if (this._bLoading) {
                return;
            }
            clearTimeout(this._iPollTimer);
            this._bLoading = true;

            if (!bBackground) {
                oRequests.setProperty("/busy", true);
            }

            var fnSuccess = function (aRows) {
                that._bLoading = false;
                that._applyRows(aRows);
                oRequests.setProperty("/busy", false);
                oRequests.setProperty("/lastRefresh", new Date());
                oRequests.setProperty("/refreshFailed", false);
                that._schedulePoll();
            };

            // keep the rows of the last successful read on screen
            var fnError = function () {
                that._bLoading = false;
                oRequests.setProperty("/busy", false);
                oRequests.setProperty("/refreshFailed", true);
                that._schedulePoll();
            };

            if (!backend.AIPR_SET) {
                integration.listRequests({
                    success: fnSuccess,
                    error: fnError
                });
                return;
            }

            this.getModel().read("/AIPrSet", {
                urlParameters: {
                    "$top": MAX_REQUESTS
                },
                success: function (data, response) {
                    fnSuccess(data.results || []);
                },
                error: function (e) {
                    fnError();
                }
            });
        },

        /**
         * Polls every 10 seconds while the list is shown and at least one request is
         * still with the AI. Stops by itself once nothing is pending.
         * @private
         */
        _schedulePoll: function () {
            var bPending = this.getModel("requests").getProperty("/counts/" + STATUS_PENDING) > 0;

            clearTimeout(this._iPollTimer);
            if (this._bActive && bPending) {
                this._iPollTimer = setTimeout(this._load.bind(this, true), POLL_INTERVAL_MS);
            }
        },

        /**
         * Newest first, plus the status counters.
         * @param {object[]} aRows AIPrSet entities
         * @private
         */
        _applyRows: function (aRows) {
            var oRequests = this.getModel("requests");
            var oCounts = { all: aRows.length, W: 0, S: 0, E: 0, C: 0 };

            aRows.forEach(function (oRow) {
                var oDate = oRow.Erdat instanceof Date ? oRow.Erdat : (oRow.Erdat ? new Date(oRow.Erdat) : null);

                // Edm.Time arrives as { ms: ... }; the mock carries plain milliseconds
                oRow.GuidHex = guidToHex(oRow.Guid);
                oRow.Erdat = oDate;
                oRow.TimeMs = oRow.Erzet && typeof oRow.Erzet === "object" ? oRow.Erzet.ms : Number(oRow.Erzet) || 0;
                oRow.SortKey = (oDate ? oDate.getTime() : 0) + oRow.TimeMs;

                if (oCounts.hasOwnProperty(oRow.Status)) {
                    oCounts[oRow.Status]++;
                }
            });

            aRows.sort(function (oA, oB) {
                return oB.SortKey - oA.SortKey;
            });

            oRequests.setProperty("/items", aRows);
            oRequests.setProperty("/counts", oCounts);
        }

    });
});
