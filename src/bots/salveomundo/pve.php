<?php
header('Access-Control-Allow-Origin: *');
header("Content-type: application/json; charset=utf-8");


setlocale(LC_ALL, NULL);
setlocale(LC_ALL, 'pt_BR');


$date = date( 'd-m-Y' );
error_reporting(E_ALL & ~E_WARNING & ~E_NOTICE);


$account_id = "cbb63596011c4bc085c148a6e801a090";
$device_id = "d0c98e2f41be4be28cb63c38c1f16bf1";
$secret = "A7XZW5DH42UI6PDBNXU6L7FFFLA3G75A";
				
$curl = curl_init();

curl_setopt_array($curl, array(
  CURLOPT_URL => "https://account-public-service-prod03.ol.epicgames.com/account/api/oauth/token",
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_ENCODING => "",
  CURLOPT_MAXREDIRS => 10,
  CURLOPT_FAILONERROR => true,
  CURLOPT_TIMEOUT => 0,
  CURLOPT_FOLLOWLOCATION => true,
  CURLOPT_HTTP_VERSION => CURL_HTTP_VERSION_1_1,
  CURLOPT_CUSTOMREQUEST => "POST",
  CURLOPT_POSTFIELDS => "grant_type=device_auth&account_id=$account_id&device_id=$device_id&secret=$secret&token_type=eg1",
  CURLOPT_HTTPHEADER => array(
    "Content-Type: application/x-www-form-urlencoded",
    "Authorization: basic MzQ0NmNkNzI2OTRjNGE0NDg1ZDgxYjc3YWRiYjIxNDE6OTIwOWQ0YTVlMjVhNDU3ZmI5YjA3NDg5ZDMxM2I0MWE="
  ),
));

$response = curl_exec($curl);


// Check for errors and display the error message
if($errno = curl_errno($curl)) {
    $error_message = curl_strerror($errno);
    echo "cURL error ({$errno}):\n {$error_message}";
}
else
{
 //   echo 'Operation completed without any errors';
}

// Close the handle
curl_close($curl);
$data = json_decode($response , true);
$account_id = $data['account_id'];
$bearer = $data['access_token'];

$lang = isset($_GET['lang'])?$_GET['lang']:'pt-BR';
$opts = array('http' =>array(
'method'  => 'GET',
'header'  => "Authorization: bearer {$bearer}\r\n".
"X-EpicGames-Language: {$lang}"
));

$context = stream_context_create($opts);
$json = file_get_contents('https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/game/v2/world/info', true, $context);


$storeFile = fopen( '/json_files/pvealerts_' . $date . '.json', 'w' );
		fwrite( $storeFile, $json );
		fclose( $storeFile );


//echo json_encode($json);
?>