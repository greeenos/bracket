// The part of Lighter's signer library (mac/vendor/lighter-signer-darwin-arm64.dylib, built by Lighter from
// github.com/elliottech/lighter-go, shipped in lighter-python 1.3.2) that Bracket uses: create a client for an API key,
// check it against the account, sign an order group, sign a change of one order's prices (the stop to break-even), set a
// market's leverage, close a position, cancel an order and make the login token that reads the account's own orders.
// Its withdraw and transfer functions are deliberately not declared.
#include <stdint.h>

typedef struct { uint8_t txType; char *txInfo; char *txHash; char *messageToSign; char *err; } SignedTxResponse;
typedef struct { char *privateKey; char *publicKey; char *err; } ApiKeyResponse;
typedef struct {
  int64_t MarketIndex; int64_t ClientOrderIndex; int64_t BaseAmount; uint32_t Price; uint8_t IsAsk; uint8_t Type;
  uint8_t TimeInForce; uint8_t ReduceOnly; uint32_t TriggerPrice; int64_t OrderExpiry;
} CreateOrderTxReq;

extern ApiKeyResponse GenerateAPIKey(void); // a fresh key pair, made locally (the self-check signs with one)
extern char *CreateClient(char *url, char *privateKey, int chainId, int apiKeyIndex, long long accountIndex);
extern char *CheckClient(int apiKeyIndex, long long accountIndex);
extern SignedTxResponse SignCreateGroupedOrders(uint8_t groupingType, CreateOrderTxReq *orders, int len, long long integratorAccountIndex,
  int integratorTakerFee, int integratorMakerFee, uint8_t selfTradeBehaviorMode, uint8_t selfTradeEqualityMode, uint8_t skipNonce,
  long long nonce, int apiKeyIndex, long long accountIndex);
typedef struct { char *str; char *err; } StrOrErr;
extern SignedTxResponse SignModifyOrder(long long marketIndex, long long index, long long baseAmount, long long price, long long triggerPrice,
  long long integratorAccountIndex, int integratorTakerFee, int integratorMakerFee, uint8_t selfTradeBehaviorMode, uint8_t selfTradeEqualityMode,
  uint8_t skipNonce, long long nonce, long long orderVersion, int apiKeyIndex, long long accountIndex);
// A market's leverage: initialMarginFraction in 1/10000 (10000 / leverage, as lighter-python's update_leverage), marginMode 0 cross / 1 isolated.
extern SignedTxResponse SignUpdateLeverage(long long marketIndex, int initialMarginFraction, int marginMode, uint8_t skipNonce,
  long long nonce, int apiKeyIndex, long long accountIndex);
// One order (closing a position: reduce-only, IOC) and the cancel of one resting order.
extern SignedTxResponse SignCreateOrder(long long marketIndex, long long clientOrderIndex, long long baseAmount, int price, int isAsk, int orderType,
  int timeInForce, int reduceOnly, int triggerPrice, long long orderExpiry, long long integratorAccountIndex, int integratorTakerFee,
  int integratorMakerFee, uint8_t selfTradeBehaviorMode, uint8_t selfTradeEqualityMode, uint8_t skipNonce, long long nonce, int apiKeyIndex, long long accountIndex);
extern SignedTxResponse SignCancelOrder(long long marketIndex, long long orderIndex, uint8_t skipNonce, long long nonce, int apiKeyIndex, long long accountIndex);
extern StrOrErr CreateAuthToken(long long deadline, int apiKeyIndex, long long accountIndex);
extern void Free(void *ptr);
